// Whose mail is it: the owner's or an agent's (Marc, 7 December 2026). Accounts can be shared with agents (Gmail with
// Muse, Outlook with Hermes), and an address meant for an agent still receives mail for the owner. So every message is
// attributed on its own; the account's "Who uses this account?" is only a prior and the list of agents to consider.
//
// The rule is fail-safe. A message is the owner's unless there is positive evidence:
//   update  a valid agent update by email (`RuntimeAgentMail`, unchanged);
//   stamp   `X-Counterphase-Agent: <agent id>`, read only from the account's own Sent copy (a Sent folder, or Gmail's
//           Sent label) and only when From is the account's address or the agent's plus-address. A stamp on any other
//           copy is never stored: a stranger must never hide mail from the owner.
//   plus    the agent's plus-address (local+<agent>@domain): on To or Cc of incoming mail (shared when the owner is
//           addressed too), the topmost Delivered-To where the provider prepends it (Gmail); on From or Reply-To of the
//           account's own sent mail. A delivery header elsewhere is only a weak sign;
//   folder  a folder or Gmail label the owner marked as the agent's;
//   thread  a direct reply (In-Reply-To, else the last reference) to a message that is the agent's. Never through an
//           older reference, so one mail cannot bridge two threads. Replies don't copy custom headers, so plus and
//           thread carry them.
//   toAgent the owner writing to an agent by email (Agents → Send, the Brief's quick reply; 7 December 2026): the
//           account's own Sent copy addressed to the agent's confirmed address with "[Counterphase]" in the subject, or
//           any copy of a message Counterphase itself sent to the agent (its Message-ID is in the outbox) that is from
//           one of the owner's addresses. The thread it starts is the agent's, not shared: the owner writing to the
//           agent is not the owner joining a conversation, and the agent's replies from its confirmed address with
//           "[Counterphase]" in the subject are the agent speaking, even when that address is one the owner uses.
//           This also works on an account whose use is "Me": only these messages and the replies to them are
//           considered there.
// Mail that only passes `AgentMailAuth` (From the account, no Sent copy) is not attributed: it stays the owner's.
// When the owner sends in an agent's thread (from this account or any of their verified addresses), the thread (its
// stored root) is shared: it shows in Mail and under the agent, and later replies are not hidden. The owner's own
// correction ("This is mine" / "This is Muse's" per thread, or always for a sender) wins over everything. Weak signals never hide mail: at most a "Maybe Muse's" chip.
//
// Pure and in memory: one pass over the messages of agent-shared accounts, linear in their number.

import Foundation

/// Who uses a mail account (Settings → Accounts → Folders & use). A prior only: each message is still attributed alone.
public enum AccountUsage: String, Codable, Sendable, CaseIterable {
    /// The owner only. Nothing on the account is ever attributed to an agent (agent updates still file as before).
    case me
    /// The owner and one or more agents.
    case shared
    /// Meant for agents. Mail without evidence is still the owner's: shown in Mail (Held back at most), never hidden.
    case agentOnly
}

/// An agent an account may carry mail for.
public struct AttributionAgent: Sendable, Hashable, Codable {
    /// The agent's id ("muse", "hermes"): what its stamp names.
    public var id: String
    public var name: String
    /// The plus tag of its address (local+<tag>@domain); its id by default.
    public var tag: String

    public init(id: String, name: String, tag: String? = nil) {
        self.id = id.lowercased(); self.name = name; self.tag = (tag ?? id).lowercased()
    }
}

/// One account as attribution sees it.
public struct AttributionAccount: Sendable, Hashable {
    public var id: String
    /// The account's own address (lower case), for plus-addresses.
    public var address: String
    public var usage: AccountUsage
    public var agents: [AttributionAgent]
    /// Folder or Gmail label → agent id: mail filed there is the agent's.
    public var agentFolders: [String: String]
    /// The provider prepends its own Delivered-To (Gmail), so the topmost one is trustworthy. Elsewhere a delivery
    /// header can be written by the sender and is only a weak sign.
    public var trustsDeliveredTo: Bool
    /// Agents' confirmed sending addresses (lower case) → agent id: the owner's "[Counterphase]" mail to one of them is
    /// that agent's (on every account, whatever its use).
    public var agentAddresses: [String: String]
    /// Message-IDs Counterphase sent to an agent (lower case, no brackets) → agent id.
    public var agentSends: [String: String]

    public init(id: String, address: String, usage: AccountUsage, agents: [AttributionAgent], agentFolders: [String: String] = [:],
                trustsDeliveredTo: Bool = false, agentAddresses: [String: String] = [:], agentSends: [String: String] = [:]) {
        self.id = id; self.address = address.lowercased(); self.usage = usage; self.agents = agents; self.agentFolders = agentFolders
        self.trustsDeliveredTo = trustsDeliveredTo
        self.agentAddresses = Dictionary(agentAddresses.map { ($0.key.lowercased(), $0.value.lowercased()) }, uniquingKeysWith: { a, _ in a })
        self.agentSends = Dictionary(agentSends.map { ($0.key.lowercased(), $0.value.lowercased()) }, uniquingKeysWith: { a, _ in a })
    }

    /// The agent an Agent only account is meant for: its mail without evidence carries "on <agent>'s account".
    public var onlyAgent: String? { usage == .agentOnly ? agents.first?.id : nil }

    /// Attribution has anything to do here: an account shared with agents, or the owner's mail to an agent.
    public var considered: Bool { (usage != .me && !agents.isEmpty) || !agentAddresses.isEmpty || !agentSends.isEmpty }

    /// The account's own agent evidence (stamp, plus-address, folders) counts: it is not the owner's alone.
    var sharedWithAgents: Bool { usage != .me && !agents.isEmpty }

    /// The agent's plus-address on this account ("alex+muse@example.com"), nil when the account has no address.
    public func plusAddress(_ agent: AttributionAgent) -> String? {
        MailAttribution.plusAddress(address, tag: agent.tag)
    }
}

/// One message as attribution reads it: headers and where its live copies are. No body text.
public struct AttributionMessage: Sendable, Hashable {
    public var id: Int64
    public var account: String
    public var mid: String
    /// The stored conversation root (`message.root`), or "": a thread correction applies where it equals the key.
    public var root: String
    public var inReplyTo: String
    public var refs: [String]
    public var from: String
    public var replyTo: [String]
    /// To and Cc.
    public var recipients: [String]
    /// The topmost Delivered-To (from the first copy stored): evidence only where the provider prepends it (Gmail).
    public var deliveredTo: String
    /// The topmost X-Original-To: a weak sign only.
    public var originalTo: String
    /// The `X-Counterphase-Agent` value of the account's own Sent copy, lower case, or "" (never from another copy).
    public var stamp: String
    /// A live copy sits in the account's Sent folder or carries Gmail's Sent label: the account sent it.
    public var sent: Bool
    /// Live folders and Gmail labels.
    public var folders: Set<String>
    public var subject: String
    public var ts: Int

    public init(id: Int64, account: String, mid: String, root: String = "", inReplyTo: String = "", refs: [String] = [],
                from: String, replyTo: [String] = [], recipients: [String] = [], deliveredTo: String = "", originalTo: String = "", stamp: String = "",
                sent: Bool = false, folders: Set<String> = [], subject: String = "", ts: Int = 0) {
        self.id = id; self.account = account; self.mid = mid.lowercased(); self.root = root.lowercased()
        self.inReplyTo = inReplyTo.lowercased(); self.refs = refs.map { $0.lowercased() }; self.from = from.lowercased()
        self.replyTo = replyTo.map { $0.lowercased() }; self.recipients = recipients.map { $0.lowercased() }
        self.deliveredTo = deliveredTo.lowercased(); self.originalTo = originalTo.lowercased(); self.stamp = stamp.lowercased(); self.sent = sent
        self.folders = folders; self.subject = subject; self.ts = ts
    }

    /// The thread key a correction is stored under: the stored root, else the Message-ID.
    public var threadKey: String { root.isEmpty ? mid : root }
    /// The message it answers directly: In-Reply-To, else the last reference. Never any earlier reference.
    public var parent: String { inReplyTo.isEmpty ? (refs.last ?? "") : inReplyTo }
}

/// The owner's correction: per thread (its root), or always for a sender. `agent` nil means "This is mine".
public struct AttributionOverride: Sendable, Hashable, Codable {
    public enum Kind: String, Codable, Sendable { case thread, sender }
    public var kind: Kind
    public var account: String
    /// The thread's root Message-ID, or the sender's address (lower case).
    public var key: String
    public var agent: String?
    public var at: Int

    public init(kind: Kind, account: String, key: String, agent: String?, at: Int) {
        self.kind = kind; self.account = account; self.key = key.lowercased(); self.agent = agent?.lowercased(); self.at = at
    }
}

/// Why a message is an agent's (or shared, or the owner's by correction).
public enum AttributionSource: String, Codable, Sendable {
    case update, stamp, plus, folder, thread, manual, sender
    /// The owner's own message to the agent through Counterphase.
    case toAgent = "to_agent"
}

/// The outcome for one message. Messages without one are the owner's, plainly.
public struct Attribution: Sendable, Hashable, Codable {
    public enum Owner: String, Codable, Sendable {
        /// The owner's, by the owner's correction (or on an agent-only account, with a chip).
        case me
        /// The agent's: out of Mail, the Brief, Held back, arrivals and Sent; listed under the agent.
        case agent
        /// The owner joined an agent's thread: shown in Mail and under the agent.
        case shared
    }

    public var owner: Owner
    /// The agent concerned (agent and shared), or the agent of the account (an agent-only account's own mail).
    public var agent: String?
    public var source: AttributionSource?
    /// A weak signal: "Maybe Muse's". Never hides anything.
    public var maybe: String?
    /// Unattributed mail on an agent-only account: shown, Held back at most, with "on Muse's account".
    public var agentAccount: String?

    public init(owner: Owner, agent: String? = nil, source: AttributionSource? = nil, maybe: String? = nil, agentAccount: String? = nil) {
        self.owner = owner; self.agent = agent; self.source = source; self.maybe = maybe; self.agentAccount = agentAccount
    }

    /// Kept out of Mail's lists, the Brief, Held back, arrivals, triage and the Sent section.
    public var hidden: Bool { owner == .agent }
    /// Listed under the agent in Agents.
    public var listedUnderAgent: Bool { owner == .agent || owner == .shared }
}

public enum MailAttribution {
    /// The header an agent adds to the mail it sends.
    public static let stampHeader = "X-Counterphase-Agent"
    /// What every message between the owner and an agent by email carries in its subject.
    public static let subjectTag = "[counterphase]"

    /// The subject carries "[Counterphase]" (any case, after "Re:" or not).
    public static func isAgentSubject(_ subject: String) -> Bool {
        subject.range(of: subjectTag, options: .caseInsensitive) != nil
    }

    /// "alex@example.com" + "muse" → "alex+muse@example.com". An address already plus-tagged keeps its base.
    public static func plusAddress(_ address: String, tag: String) -> String? {
        let a = address.trimmingCharacters(in: .whitespaces).lowercased()
        guard let at = a.lastIndex(of: "@"), !tag.isEmpty else { return nil }
        var local = String(a[..<at])
        if let plus = local.firstIndex(of: "+") { local = String(local[..<plus]) }
        guard !local.isEmpty else { return nil }
        return local + "+" + tag.lowercased() + a[at...]
    }

    /// Attributes every message of the considered accounts. `updates` maps a mail filed as an agent's update to its
    /// agent. `owner` holds the owner's verified addresses (every connected account): a message from one of them is
    /// the owner speaking. Returns only messages with something to say; every other message is the owner's. Plain mail
    /// on an Agent only account gets no row: its chip comes from the account (`AttributionAccount.onlyAgent`).
    public static func attribute(_ messages: [AttributionMessage], accounts: [AttributionAccount],
                                 updates: [Int64: String] = [:], overrides: [AttributionOverride] = [],
                                 owner: Set<String> = []) -> [Int64: Attribution] {
        let byAccount = Dictionary(accounts.filter(\.considered).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        guard !byAccount.isEmpty else { return [:] }
        var grouped: [String: [AttributionMessage]] = [:]
        for m in messages where byAccount[m.account] != nil { grouped[m.account, default: []].append(m) }
        let ownerAddresses = Set(owner.map { $0.lowercased() } + accounts.map(\.address)).subtracting([""])
        let reached = sentToAgents(grouped, byAccount, owner: ownerAddresses)
        var out: [Int64: Attribution] = [:]
        for (id, list) in grouped {
            guard var account = byAccount[id] else { continue }
            account.agentSends.merge(reached, uniquingKeysWith: { a, _ in a })
            let mine = overrides.filter { $0.account == id }
            out.merge(attribute(list, account: account, updates: updates, overrides: mine, owner: ownerAddresses),
                      uniquingKeysWith: { a, _ in a })
        }
        return out
    }

    /// The owner's messages to agents, known by their own Sent copy on one account (Message-ID → agent). Each other
    /// account that received the same message from one of the owner's addresses (the shared account the agent reads,
    /// a forward to the owner's other inbox) files it under the agent too, even when Counterphase did not send it or
    /// its outbox no longer remembers it (7 December 2026: the owner's test mail to Muse sat in both inboxes). Only a
    /// Sent copy starts it, so a stranger reusing a Message-ID cannot.
    static func sentToAgents(_ grouped: [String: [AttributionMessage]], _ byAccount: [String: AttributionAccount],
                             owner: Set<String>) -> [String: String] {
        var out: [String: String] = [:]
        for (id, list) in grouped {
            guard let account = byAccount[id], list.contains(where: \.sent) else { continue }
            let c = Context(account, owner: owner)
            for m in list where m.sent && !m.mid.isEmpty {
                if let agent = c.ownerToAgent(m), out[m.mid] == nil { out[m.mid] = agent }
            }
        }
        return out
    }

    /// Direct evidence for one message: the agent, why, and whether the owner is addressed too (then it is shared).
    struct Evidence {
        var agent: String
        var source: AttributionSource
        var ownerToo = false
    }

    /// What every message of one account is checked against, worked out once per pass.
    struct Context {
        let account: AttributionAccount
        let known: Set<String>
        /// (agent id, its plus-address), in the account's order.
        let plus: [(String, String)]
        let owner: Set<String>
        let folders: [(String, String)]
        /// The account's own evidence counts (stamp, plus-address, folders): not an account of the owner's alone.
        let shared: Bool
        let toAgent: [String: String]
        let sends: [String: String]

        init(_ account: AttributionAccount, owner: Set<String>) {
            self.account = account
            shared = account.sharedWithAgents
            let accountAgents = shared ? account.agents : []
            toAgent = account.agentAddresses
            sends = account.agentSends
            let known = Set(accountAgents.map(\.id)).union(toAgent.values).union(sends.values)
            self.known = known
            plus = accountAgents.compactMap { a in account.plusAddress(a).map { (a.id, $0) } }
            self.owner = owner.union([account.address]).subtracting([""])
            folders = shared ? account.agentFolders.map { ($0.key, $0.value.lowercased()) }.filter { known.contains($0.1) }.sorted { $0.0 < $1.0 } : []
        }

        /// The owner writing to an agent by email (see `toAgent` at the top).
        func ownerToAgent(_ m: AttributionMessage) -> String? {
            if let agent = sends[m.mid], m.sent || owner.contains(m.from) { return agent }
            guard m.sent, MailAttribution.isAgentSubject(m.subject), !toAgent.isEmpty else { return nil }
            return m.recipients.lazy.compactMap { toAgent[$0] }.first
        }

        /// The agent answering by email: from its confirmed address, with "[Counterphase]" in the subject.
        func agentSpeaking(_ m: AttributionMessage) -> Bool {
            toAgent[m.from] != nil && MailAttribution.isAgentSubject(m.subject)
        }
    }

    static func evidence(_ m: AttributionMessage, account: AttributionAccount, updates: [Int64: String],
                         owner: Set<String> = []) -> Evidence? {
        evidence(m, Context(account, owner: owner), updates: updates)
    }

    static func evidence(_ m: AttributionMessage, _ c: Context, updates: [Int64: String]) -> Evidence? {
        if let agent = updates[m.id]?.lowercased(), c.known.contains(agent) { return Evidence(agent: agent, source: .update) }
        if let agent = c.ownerToAgent(m) { return Evidence(agent: agent, source: .toAgent) }
        guard c.shared else { return nil }
        if m.sent {
            // The stamp counts only on the account's own sent mail, from the account's address or the agent's plus-address.
            if !m.stamp.isEmpty, c.known.contains(m.stamp),
               m.from == c.account.address || c.plus.contains(where: { $0.0 == m.stamp && $0.1 == m.from }) {
                return Evidence(agent: m.stamp, source: .stamp)
            }
            for (agent, plus) in c.plus where m.from == plus || m.replyTo.contains(plus) {
                return Evidence(agent: agent, source: .plus)
            }
        } else if !c.plus.isEmpty {
            for (agent, plus) in c.plus where m.recipients.contains(plus) || (c.account.trustsDeliveredTo && m.deliveredTo == plus) {
                let ownerAddressed = m.recipients.contains { c.owner.contains($0) }
                return Evidence(agent: agent, source: .plus, ownerToo: ownerAddressed)
            }
        }
        for (folder, agent) in c.folders where m.folders.contains(folder) { return Evidence(agent: agent, source: .folder) }
        return nil
    }

    static func attribute(_ messages: [AttributionMessage], account: AttributionAccount, updates: [Int64: String],
                          overrides: [AttributionOverride], owner: Set<String> = []) -> [Int64: Attribution] {
        let context = Context(account, owner: owner)
        let owner = context.owner, known = context.known
        let threadRules = Dictionary(overrides.filter { $0.kind == .thread }.map { ($0.key, $0) },
                                     uniquingKeysWith: { a, b in a.at >= b.at ? a : b })
        let senderRules = Dictionary(overrides.filter { $0.kind == .sender }.map { ($0.key, $0) },
                                     uniquingKeysWith: { a, b in a.at >= b.at ? a : b })
        let count = messages.count
        var index: [String: Int] = [:]
        index.reserveCapacity(count)
        for (i, m) in messages.enumerated() where index[m.mid] == nil { index[m.mid] = i }

        // The owner's own word first (newest of the thread and sender rules), then direct evidence.
        var rule: [AttributionOverride?] = Array(repeating: nil, count: count)
        var direct: [Evidence?] = Array(repeating: nil, count: count)
        var sharedThreads = Set<String>()
        for (i, m) in messages.enumerated() {
            let r = [threadRules[m.threadKey], senderRules[m.from]].compactMap { $0 }.max { $0.at < $1.at }
            if let r { rule[i] = r; if r.agent == nil { sharedThreads.insert(m.threadKey) }; continue }
            direct[i] = evidence(m, context, updates: updates)
            // The owner joined the thread: they sent in it (or wrote from one of their addresses) with no sign of the
            // agent, or they are addressed beside the agent. Sharing only ever shows mail, never hides it.
            if let e = direct[i] {
                if e.ownerToo { sharedThreads.insert(m.threadKey) }
            } else if (m.sent || owner.contains(m.from)) && !context.agentSpeaking(m) {
                sharedThreads.insert(m.threadKey)
            }
        }

        // Replies inherit only from the message they answer directly (In-Reply-To, else the last reference), never
        // through an older reference, so one mail can't bridge an agent's thread into the owner's.
        var result: [Attribution?] = Array(repeating: nil, count: count)
        var done = [Bool](repeating: false, count: count)
        var onStack = [Bool](repeating: false, count: count)
        func decide(_ i: Int) -> Attribution? {
            let m = messages[i]
            let shared = sharedThreads.contains(m.threadKey)
            if let r = rule[i] {
                let source: AttributionSource = r.kind == .thread ? .manual : .sender
                if let agent = r.agent, known.contains(agent) { return Attribution(owner: .agent, agent: agent, source: source) }
                return Attribution(owner: .me, source: source)
            }
            if let e = direct[i] {
                // In a shared thread only the agent's own sent mail (and its updates) stay out of Mail.
                let own = m.sent || e.source == .update || e.source == .toAgent
                return Attribution(owner: (shared || e.ownerToo) && !own ? .shared : .agent, agent: e.agent, source: e.source)
            }
            guard let p = index[m.parent], let up = result[p], up.owner != .me, let agent = up.agent else { return nil }
            return Attribution(owner: shared || up.owner == .shared ? .shared : .agent, agent: agent, source: .thread)
        }
        for start in 0..<count where !done[start] {
            var stack = [start]
            onStack[start] = true
            while let i = stack.last {
                if rule[i] == nil, direct[i] == nil, let p = index[messages[i].parent], p != i, !done[p], !onStack[p] {
                    onStack[p] = true
                    stack.append(p)
                    continue
                }
                result[i] = decide(i)
                done[i] = true
                onStack[i] = false
                stack.removeLast()
            }
        }

        // What the agent wrote to whom: a weak sign on later mail from those people.
        var agentCorrespondents: [String: Set<String>] = [:]
        for (i, m) in messages.enumerated() where m.sent {
            if let a = result[i], a.owner != .me, let agent = a.agent { agentCorrespondents[agent, default: []].formUnion(m.recipients) }
        }
        let names = account.agents.filter { !$0.name.isEmpty }.map { ($0.id, $0.name) }
        var out: [Int64: Attribution] = [:]
        for (i, m) in messages.enumerated() {
            if let a = result[i] { out[m.id] = a; continue }
            guard !m.sent else { continue }
            // The owner's mail: weak signs add a chip ("Maybe Muse's"); nothing is hidden.
            let weakDelivery = m.deliveredTo.isEmpty && m.originalTo.isEmpty ? nil
                : context.plus.first { m.deliveredTo == $0.1 || m.originalTo == $0.1 }?.0
            let maybe = weakDelivery
                ?? agentCorrespondents.first(where: { $0.value.contains(m.from) })?.key
                ?? names.first(where: { m.subject.range(of: $0.1, options: .caseInsensitive) != nil })?.0
            if let maybe { out[m.id] = Attribution(owner: .me, maybe: maybe) }
        }
        return out
    }

    /// Hover text for an attribution: "Muse's: replied to a mail Muse sent".
    public static func help(_ a: Attribution, name: (String) -> String) -> String {
        if a.owner == .me {
            if a.source == .manual { return "Yours: you said this thread is yours" }
            if a.source == .sender { return "Yours: you said mail from this sender is yours" }
            if let agent = a.agentAccount {
                return "On \(name(agent))'s account, but nothing shows it is \(name(agent))'s mail, so it stays in Mail"
            }
            if let maybe = a.maybe { return "Maybe \(name(maybe))'s. Nothing certain, so it stays in Mail" }
            return "Yours"
        }
        let who = a.agent.map(name) ?? "An agent"
        let why: String = switch a.source {
        case .update: "an update \(who) sent you"
        case .stamp: "sent by \(who) (its Counterphase stamp)"
        case .plus: "sent to or from \(who)'s address"
        case .folder: "filed in \(who)'s folder"
        case .thread: "replied to a mail \(who) sent"
        case .toAgent: "you wrote to \(who) through Counterphase"
        case .manual: "you said this thread is \(who)'s"
        case .sender: "you said mail from this sender is \(who)'s"
        case nil: "\(who)'s mail"
        }
        if a.owner == .shared { return "Shared with \(who): you wrote in this thread, so it stays in Mail. \(who)'s side: \(why)" }
        return "\(who)'s: \(why)"
    }
}
