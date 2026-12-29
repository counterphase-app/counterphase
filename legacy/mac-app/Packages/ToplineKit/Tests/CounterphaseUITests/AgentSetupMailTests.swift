// Set-up at pairing, with no step for the owner (7 December 2026; Marc: "no work for the owner or their users.
// Everything happens automatically and correctly at pairing"). Pairing an email agent emails it the set-up once; a new
// instructions revision is sent once and never twice; without an address the owner copies the request; a signed
// agent's emailed key is pinned; an account an agent writes from is offered as shared. The Counterphase folder being
// made automatically is AgentMailFolderWriterTests. Synthetic names, addresses and keys only; the fake send records.

import Testing
import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

private let museAddress = "muse@agents.example"

@MainActor @Suite struct AgentSetupMailTests {
    func pairedMuse(_ h: PushHarness, trust: EmailPairing.Trust = .sender, senders: [String] = [museAddress]) throws -> PushAgentsModel {
        try h.engine.pairEmail(agent: "muse", name: "Muse", address: "alex@example.test", account: "icloud", via: .copied, trust: trust,
                               senders: senders)
        return PushAgentsModel(engine: h.engine)
    }

    func text(_ p: EmailPairing) -> String { AgentSetupMail.text(for: p, accounts: [], hermes: false) }

    /// The row's "It sends you updates" line.
    func detail(_ p: EmailPairing) -> String? {
        let at = p.instructionsUpdated ?? p.setupMailed ?? Date()
        return AgentConnections.rows(roster: AgentRoster(), dispatch: [], personal: [], sources: AgentSourceSettings(), mail: [p],
                                     now: at, installed: { _ in false })
            .first { $0.mail?.agent == "muse" }?.capabilities.first { $0.kind == .updates }?.detail
    }

    @Test func pairingEmailsTheSetUpOnceToTheAgentItself() async throws {
        let h = try PushHarness()
        let push = try pairedMuse(h)
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        let p = try #require(push.email.pairings["muse"])
        let row = try AgentSetupMail.send(text(p), pairing: p, outbox: o, push: push, update: false).get()
        await settle(o)

        #expect(mail.calls.count == 1)
        let call = try #require(mail.calls.first)
        #expect(call.request.to == [museAddress], "to the agent, never to the owner")
        #expect(call.request.subject == "[Counterphase] " + AgentMailSetup.title)
        #expect(call.request.plain.contains(AgentMailSetup.filingLine) || call.request.plain.contains(AgentMailSetup.filingShortLine),
                "it covers filing under Counterphase, as optional")
        let after = try #require(push.email.pairings["muse"])
        #expect(after.setupRevision == AgentMailSetup.revision && after.setupMailed != nil && after.setupMessageID == row.mid)
        #expect(after.instructionsUpdated == nil)
        #expect(AgentSetupMail.due(Array(push.email.pairings.values)).isEmpty, "this version's instructions went; nothing more is due")

        // The row says so until its first update.
        #expect(detail(after)?.hasPrefix("Setup sent · ") == true)
    }

    @Test func aNewRevisionIsSentOnceInTheSameThreadAndNeverTwice() async throws {
        let h = try PushHarness()
        let push = try pairedMuse(h)
        // Set up under the previous instructions, and already sending updates.
        push.noteSetupMailed("muse", revision: AgentMailSetup.revision - 1, messageID: "setup-1@example.test", update: false)
        let old = try #require(push.email.pairings["muse"])
        #expect(AgentSetupMail.due([old]).map(\.agent) == ["muse"])

        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        for p in AgentSetupMail.due(Array(push.email.pairings.values)) {
            _ = AgentSetupMail.send(text(p), pairing: p, outbox: o, push: push, update: true)
        }
        await settle(o)
        #expect(mail.calls.count == 1)
        let call = try #require(mail.calls.first)
        #expect(call.request.subject == "Re: [Counterphase] " + AgentMailSetup.title)
        #expect(call.request.inReplyTo == "setup-1@example.test", "threaded under the first set-up")
        #expect(call.request.plain.hasPrefix(AgentMailSetup.title + "\n\n" + AgentSetupMail.updatePreface))
        let now = try #require(push.email.pairings["muse"])
        #expect(now.setupRevision == AgentMailSetup.revision && now.instructionsUpdated != nil)
        #expect(now.setupMessageID == "setup-1@example.test", "the thread stays the first set-up's")

        // A second launch of the same version: nothing is due, nothing goes.
        #expect(AgentSetupMail.due(Array(push.email.pairings.values)).isEmpty)
        // Once it is sending updates, its row says so quietly.
        var heard = now
        heard.lastUpdate = heard.instructionsUpdated
        #expect(detail(heard)?.hasSuffix(" · Sent updated instructions") == true)
    }

    @Test func anUndoneUpdateIsStillNotSentAgain() async throws {
        let h = try PushHarness()
        let push = try pairedMuse(h)
        push.noteSetupMailed("muse", revision: 1, messageID: nil, update: false)
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        let p = try #require(AgentSetupMail.due(Array(push.email.pairings.values)).first)
        let row = try AgentSetupMail.send(text(p), pairing: p, outbox: o, push: push, update: true).get()
        o.undo(row.id)
        await settle(o)
        #expect(mail.calls.isEmpty)
        #expect(AgentSetupMail.due(Array(push.email.pairings.values)).isEmpty, "never more than once per version")
    }

    @Test func neverSetUpOrNeverHeardFromIsNotDue() throws {
        let h = try PushHarness()
        let push = try pairedMuse(h)
        #expect(AgentSetupMail.due(Array(push.email.pairings.values)).isEmpty, "a fresh pairing gets the set-up, not an update")
    }

    @Test func withoutAnAddressTheOwnerCopiesTheRequest() async throws {
        let h = try PushHarness()
        let push = try pairedMuse(h, trust: .signed, senders: [])
        let p = try #require(push.email.pairings["muse"])
        #expect(AgentEmailRecipient(p) == nil && !AgentSetupMail.canMail(p, unreadable: []))
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        guard case .failure(let e) = AgentSetupMail.send(text(p), pairing: p, outbox: o, push: push, update: false) else {
            Issue.record("sent without an address"); return
        }
        #expect(e.message.contains("copy the request"))
        await settle(o)
        #expect(mail.calls.isEmpty && push.email.pairings["muse"]?.setupMailed == nil)
    }

    @Test func aChatGPTDotIsNeverEmailedItsSetUp() throws {
        let h = try PushHarness()
        let push = try pairedMuse(h, senders: ["dots@example.test"])
        let p = try #require(push.email.pairings["muse"])
        let dots = MailAssistant(id: "a1", kind: .chatgptDots, name: "Dots", senders: ["dots@example.test"], created: Date(timeIntervalSince1970: 0))
        let unreadable = AgentSetupMail.unreadable([dots])
        #expect(!AgentSetupMail.canMail(p, unreadable: unreadable))
        h.engine.noteSetupMailed("muse", revision: 1, messageID: nil, update: false)
        #expect(AgentSetupMail.due(EmailPairingBook.load(from: h.store).pairings.values.map { $0 }, unreadable: unreadable).isEmpty)
    }

    @Test func aSignedAgentsEmailedKeyIsPinned() throws {
        var h = try PushHarness()
        h.clock = MailVector.now
        _ = try pairedMuse(h, trust: .signed)
        let pass = "Authentication-Results: mx.example.test; dkim=pass header.d=agents.example; dmarc=pass header.from=agents.example"
        let reply = "Done.\n\(AgentMailSetup.keyLine) ed25519:\(MailVector.publicKey)\nfingerprint: 65b60673d6ed884b\n"
        // From another address: not its key.
        let stranger = h.engine.receive(mail: [AgentMail(id: 1, subject: "Re: [Counterphase] " + AgentMailSetup.title, sender: "other@agents.example",
                                                         text: reply, headers: pass)])
        #expect(stranger.pinned.isEmpty)
        let r = h.engine.receive(mail: [AgentMail(id: 2, subject: "Re: [Counterphase] " + AgentMailSetup.title, sender: museAddress,
                                                  text: reply, headers: pass)])
        #expect(r.pinned == ["muse"] && r.filed == [2])
        #expect(EmailPairingBook.load(from: h.store).pairings["muse"]?.fingerprint == MailVector.fingerprint)
        #expect(h.engine.pinnedKey("muse")?.base64EncodedString() == MailVector.publicKey)
    }
}

// MARK: - Settings: Set up emails the agent; no address means Copy; the shared account is suggested

@MainActor @Suite struct AgentSetupMailSettingsTests {
    @Test func addingAnAssistantEmailsItsSetUpAndCopiesNothing() async throws {
        let f = try AgentFlowHarness()
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        f.agentEmail = o
        let m = f.settings()
        m.startAddingAgent()
        m.startAddingAssistant()
        m.chooseAssistantKind(.metaMuse)
        m.agentsState.assistantSender = museAddress
        m.addEmailingAssistant()
        await settle(o)

        #expect(mail.calls.count == 1 && mail.calls.first?.request.to == [museAddress])
        #expect(f.copied.isEmpty, "nothing for the owner to paste")
        let p = try #require(EmailPairingBook.load(from: f.h.store).pairings.values.first)
        #expect(p.setupRevision == AgentMailSetup.revision && p.setupMailed != nil)
        let row = try #require(m.finishingRow)
        let finish = m.agentFinish(row)
        #expect(finish.line == "Counterphase emailed Muse its set-up. " + AgentMailPromise.line("Muse"))
        #expect(finish.lineHelp?.contains("up to Muse, not Counterphase") == true)
        #expect(finish.primary == nil, "no Copy request when it was emailed")
        #expect(m.agentsState.notes[row.key]?.hasPrefix("Emailing Muse its set-up") == true)
    }

    @Test func aChatGPTDotStillCopies() async throws {
        let f = try AgentFlowHarness()
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        f.agentEmail = o
        let m = f.settings()
        m.startAddingAssistant()
        m.chooseAssistantKind(.chatgptDots)
        m.agentsState.assistantSender = "dots@example.test"
        m.addEmailingAssistant()
        await settle(o)
        #expect(mail.calls.isEmpty)
        #expect(m.agentFinish(try #require(m.finishingRow)).primary?.action == .copyRequest)
    }

    @Test func withoutAnAddressSetUpSaysToCopyTheRequest() throws {
        let f = try AgentFlowHarness()
        let mail = FakeAgentMail()
        f.agentEmail = agentOutbox(mail)
        let m = f.settings()
        let row = AgentConnection(key: "hermes", name: "Hermes", known: .hermes)
        #expect(!m.canMailSetup(row))
        m.mailEmailSetup(row)
        #expect(m.agentsState.notes["hermes"] == "Hermes has no address to write to yet: copy the request and give it to Hermes.")
        #expect(mail.calls.isEmpty && EmailPairingBook.load(from: f.h.store).pairings.isEmpty)
    }

    @Test func anAccountAnAgentWritesFromIsSuggestedAsSharedAndThenEmailed() async throws {
        let f = try AgentFlowHarness(account: nil)
        try MailAccounts.save([
            MailAccount(id: "mine", provider: .other, host: "imap.example.test", username: "ada@example.test", folders: []),
            MailAccount(id: "musebox", provider: .other, host: "imap.agents.example", username: museAddress, folders: []),
        ], to: f.h.store)
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        f.agentEmail = o
        let m = f.settings()
        m.startAddingAssistant()
        m.chooseAssistantKind(.metaMuse)
        m.agentsState.assistantSender = museAddress
        m.addEmailingAssistant()
        await settle(o)
        #expect(mail.calls.isEmpty, "while the account is the owner's, nothing is emailed to it")

        let s = m.usageSuggestions
        #expect(s.map(\.account.id) == ["musebox"] && s.first?.agent.name == "Muse", "only the account it writes from")
        let agent = try #require(s.first?.agent)
        m.acceptUsageSuggestion(account: "musebox", agent: agent)
        let saved = try #require(m.accounts.first { $0.id == "musebox" })
        #expect(saved.usage == .shared && saved.agents.map(\.id) == [agent.id])
        #expect(m.usageSuggestions.isEmpty, "one click, then it is described")
        await settle(o)
        #expect(mail.calls.count == 1 && mail.calls.first?.request.to == [museAddress], "now its address, so its set-up goes")
    }

    @Test func notNowIsRemembered() throws {
        let f = try AgentFlowHarness(account: nil)
        try MailAccounts.save([MailAccount(id: "musebox", provider: .other, host: "imap.agents.example", username: museAddress, folders: [])],
                              to: f.h.store)
        let m = f.settings()
        m.startAddingAssistant()
        m.chooseAssistantKind(.metaMuse)
        m.agentsState.assistantSender = museAddress
        m.addEmailingAssistant()
        let agent = try #require(m.usageSuggestions.first?.agent)
        m.dismissUsageSuggestion(account: "musebox", agent: agent.id)
        #expect(m.usageSuggestions.isEmpty)
        #expect(f.settings().usageSuggestions.isEmpty, "remembered after the window closes")
        #expect(m.accounts.first?.usage == .me, "left as the owner's; the per-message rules still apply")
    }

    @Test func plusAddressingIsOfferedWhereTheProviderHasIt() {
        #expect(AgentMailSetup.plusAddressing(.gmail) && AgentMailSetup.plusAddressing(.icloud) && AgentMailSetup.plusAddressing(.outlook))
        #expect(!AgentMailSetup.plusAddressing(.other))
    }
}
