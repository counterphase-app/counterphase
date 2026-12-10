// The set-up, emailed to the agent itself (7 December 2026; Marc: "no work for the owner or their users. Everything
// happens automatically and correctly at pairing"). Once the agent's own address is known, Set up emails it the full
// instructions through the agent email outbox (Mail's guarded send, the undo pause, a [Counterphase] subject); Copy
// request is only the fallback when there is no address. When the instructions change in a new version
// (`AgentMailSetup.revision`), every paired email agent with an address gets the new text once, in the same thread,
// and its row says "Sent updated instructions". A signed agent's reply with its public key is pinned by the intake.

import Foundation
import CounterphaseMail
import CounterphaseAgentKit
import CounterphaseCore

@MainActor
public enum AgentSetupMail {
    /// The line that opens updated instructions.
    public static let updatePreface = "Updated instructions from Counterphase. They replace the earlier ones; your key and my addresses stay the same."

    /// Emails `text` (the agent's set-up) to the pairing's own address. Threaded under the first set-up when there was
    /// one. Notes the revision at once, so a version's instructions never go twice, even when this one is undone.
    @discardableResult
    public static func send(_ text: String, pairing: EmailPairing, outbox: AgentEmailOutbox, push: PushAgentsModel,
                            update: Bool) -> Result<AgentEmailSend, AgentEmailProblem> {
        guard let r = AgentEmailRecipient(pairing) else {
            return .failure(AgentEmailProblem("\(pairing.name) has no address yet: copy the request instead."))
        }
        let thread = pairing.setupMessageID.map { AgentEmailThread(messageID: $0, subject: AgentMailTransport.subjectPrefix + " " + AgentMailSetup.title) }
        let body = update ? prefaced(text) : text
        let result = outbox.send(body, to: r, thread: thread, about: "setup:" + pairing.agent)
        if case .success(let s) = result {
            push.noteSetupMailed(pairing.agent, revision: AgentMailSetup.revision, messageID: s.mid, update: update)
        }
        return result
    }

    /// The updated instructions: the title stays the first line (so the subject is the set-up's), then the preface.
    static func prefaced(_ text: String) -> String {
        guard let cut = text.firstIndex(of: "\n") else { return updatePreface + "\n\n" + text }
        return String(text[..<cut]) + "\n\n" + updatePreface + "\n" + String(text[cut...])
    }

    /// Paired email agents due the current instructions: an address to write to, set up before (its set-up was emailed,
    /// or it already sent updates), on an older revision.
    public static func due(_ pairings: [EmailPairing], unreadable: Set<String> = []) -> [EmailPairing] {
        pairings.filter { p in
            canMail(p, unreadable: unreadable) && (p.setupMailed != nil || p.lastUpdate != nil)
                && (p.setupRevision ?? 1) < AgentMailSetup.revision
        }.sorted { $0.agent < $1.agent }
    }
}

extension AgentSetupMail {
    /// The instructions for a pairing: the signed request, or the short one for an agent trusted by its address. The
    /// plus-address rule is added for the account it is listed on (Folders & use), else the account its updates go to.
    public static func text(for p: EmailPairing, accounts: [MailAccount], hermes: Bool, from fallback: String? = nil,
                            canReadMail: Bool = true) -> String {
        let own = correspondence(agentID: p.agent, account: p.account, accounts: accounts)
        return p.trust == .sender
            ? AgentMailSetup.senderRequest(name: p.name, address: p.address, from: p.senders.first, correspondence: own, canReadMail: canReadMail)
            : AgentMailSetup.request(name: p.name, address: p.address, hermes: hermes, from: p.senders.first ?? fallback, correspondence: own)
    }

    /// The agent's plus-address for mail it sends for the owner.
    public static func correspondence(agentID: String, account: String?, accounts: [MailAccount]) -> (agentID: String, plusAddress: String)? {
        let linked = accounts.first { $0.agents.contains { $0.id == agentID } } ?? accounts.first { $0.id == account }
        guard let a = linked, let plus = MailAttribution.plusAddress(a.username, tag: agentID) else { return nil }
        return (agentID, plus)
    }

    /// Addresses never emailed a set-up, which would only land in the owner's inbox: assistants that cannot read mail
    /// (ChatGPT dots write from the owner's own account), and the owner's own connected accounts still marked "Me" (an
    /// agent such as Hermes sending through the owner's mailbox). Once an account is shared with the agent, it is its.
    public static func unreadable(_ assistants: [MailAssistant], accounts: [MailAccount] = []) -> Set<String> {
        let dots = assistants.filter { $0.kind == .chatgptDots }.flatMap(\.senders)
        let own = accounts.filter { $0.usage == .me }.map(\.username)
        return Set((dots + own).map { $0.trimmingCharacters(in: .whitespaces).lowercased() })
    }

    /// The pairing can be emailed its set-up: it has an address, and that address is not a ChatGPT dot's.
    public static func canMail(_ p: EmailPairing, unreadable: Set<String>) -> Bool {
        guard let r = AgentEmailRecipient(p) else { return false }
        return !unreadable.contains(r.address)
    }
}
