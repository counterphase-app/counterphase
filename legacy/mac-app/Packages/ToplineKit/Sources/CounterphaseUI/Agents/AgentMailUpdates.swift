// Remote agents send updates by email (owner, 4 December 2026; docs/specs/counterphase-mail-updates-1.md;
// CounterphaseAgentKit/AgentMailTransport.swift has the format). An agent on another machine cannot reach
// ~/.counterphase, and nothing listens on this Mac, so:
//
//   set up     Signed (Hermes and agents that can keep a key): the agent makes an Ed25519 key pair on its own machine
//              and keeps the private half. "Set up for me" asks it through the Runs API (no secret in the request) and
//              reads the public key from its reply; "Copy request" asks the same by paste and the owner pastes the
//              key back. Counterphase pins the public key (Keychain) and shows its fingerprint on hover. Nothing secret
//              is ever sent, shown or copied.
//              Trusted sender (a ChatGPT dot, Claude Duet: assistants that cannot keep a key): the owner confirms the
//              address it writes from; no key at all.
//   receive    synced inbox mail whose subject starts "[Counterphase]" is read: a signed update verified with a pinned
//              key, or an unsigned one from a confirmed sender whose provider check passed (AgentMailAuth), within the
//              time window and with an event id never seen before, becomes the same update the inbox folder produces
//              (PushInboxEngine.apply), and the mail is filed: kept out of Mail's lists, Held back, its cue and the
//              Brief, and archived on the server. This runs before lanes are shown, so an update from the owner's own
//              address (Hermes and dots send from it) is an agent update, never a note to self. Anything else stays
//              ordinary mail; the agent's row says so quietly on hover.
//   allow      the first valid update completes a signed pairing (the owner pinned its key); a trusted sender's first
//              update asks "Allow <agent> to send you updates?".
//   never      an update is information. Opening, dismissing or archiving a needs_me update approves nothing.
//   disconnect the pinned key goes; its mail is ordinary mail again.

import Foundation
import CryptoKit
import GRDB
import SystemConfiguration
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch
import CounterphaseMail

// MARK: - Stored state

/// One agent set up to send updates by email.
public struct EmailPairing: Codable, Sendable, Hashable {
    /// How the request reached the agent: through the Runs API, or copied for the owner to paste.
    public enum Via: String, Codable, Sendable { case runsAPI, copied }
    /// Signed: every update carries an Ed25519 signature checked with its pinned public key. Sender: it cannot keep a
    /// key, so an unsigned update is accepted from its confirmed address when the mail provider's check passed; such
    /// updates are notices only.
    public enum Trust: String, Codable, Sendable { case signed, sender }

    public var agent: String
    public var name: String
    /// Where its updates go: one of the owner's own addresses.
    public var address: String
    public var account: String?
    public var via: Via
    public var trust: Trust
    public var requested: Date
    /// Lower-case addresses its mail came from: learned from signed mail, or confirmed by the owner for a sender pairing.
    public var senders: [String] = []
    /// The pinned key's fingerprint ("65b6 0673 d6ed 884b"); nil until its public key is pinned.
    public var fingerprint: String?
    /// The Send to agent request that asked for its key, whose reply carries it.
    public var setupSend: String?
    public var lastUpdate: Date?
    /// The last mail that looked like its update but could not be used, and why (a quiet hover on its row).
    public var problemAt: Date?
    public var problem: String?
    /// The set-up emailed to the agent's own address (7 December 2026: no step for the owner): when, which revision of
    /// the instructions (`AgentMailSetup.revision`), and its Message-ID, so later instructions join the same thread.
    public var setupMailed: Date?
    public var setupRevision: Int?
    public var setupMessageID: String?
    /// Updated instructions went out after a new version of the app ("Sent updated instructions").
    public var instructionsUpdated: Date?

    public init(agent: String, name: String, address: String, account: String? = nil, via: Via, trust: Trust = .signed,
                senders: [String] = [], requested: Date) {
        self.agent = agent; self.name = name; self.address = address; self.account = account; self.via = via; self.trust = trust
        self.senders = senders.map { $0.lowercased() }; self.requested = requested
    }

    /// A signed pairing can check updates once its public key is pinned.
    public var ready: Bool { trust == .sender || fingerprint != nil }
}

/// The pairings, the updates already used (replays are refused by event id) and the mail filed away.
public struct EmailPairingBook: Codable, Sendable, Hashable {
    public static let key = "agents.push.email"
    /// Seen ids are kept a day longer than an update may be old, at most this many.
    public static let maxSeen = 2_000
    /// Filed mail ids are kept two weeks (long enough for the archive to reach the server), at most this many.
    public static let maxFiled = 500
    public static let keepFiled: TimeInterval = 14 * 86_400

    public var pairings: [String: EmailPairing] = [:]
    /// "agent:event id" → when it was used.
    public var seen: [String: Date] = [:]
    /// Mail id (as text) → when it was filed.
    public var filed: [String: Date] = [:]
    /// Updates from agents waiting for Allow (checked on arrival), as envelopes, newest last.
    public var held: [String: [Data]] = [:]
    /// "agent:event id" → the update's Message-ID and subject, so a message about it goes in the same thread
    /// (AgentEmailSend.swift). Optional, so a book saved before reads as it was.
    public var threads: [String: AgentEmailThread]?
    /// The owner's messages an agent picked up (a "received" update in their thread): Message-ID → when. A receipt on
    /// the owner's message on the agent's page, never an item (7 December 2026).
    public var pickups: [String: Date]?
    /// The Message-IDs of those "received" mails, so "Muse answered" waits for the real answer.
    public var receipts: [String: Date]?
    public init() {}

    /// At most this many update threads are kept, the newest.
    public static let maxThreads = 300

    public static func load(from store: CounterphaseStore) -> EmailPairingBook {
        ((try? store.setting(key, as: EmailPairingBook.self)) ?? nil) ?? EmailPairingBook()
    }
    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    public var filedIDs: Set<Int64> { Set(filed.keys.compactMap { Int64($0) }) }
    public var senders: Set<String> { Set(pairings.values.flatMap(\.senders)) }

    mutating func trim(now: Date) {
        let seenCutoff = now.addingTimeInterval(-(AgentMailTransport.maxAge + 86_400))
        seen = seen.filter { $0.value > seenCutoff }
        if seen.count > Self.maxSeen { seen = Dictionary(uniqueKeysWithValues: seen.sorted { $0.value > $1.value }.prefix(Self.maxSeen).map { ($0.key, $0.value) }) }
        let filedCutoff = now.addingTimeInterval(-Self.keepFiled)
        filed = filed.filter { $0.value > filedCutoff }
        if var t = threads {
            t = t.filter { ($0.value.at ?? now) > filedCutoff }
            if t.count > Self.maxThreads {
                t = Dictionary(uniqueKeysWithValues: t.sorted { ($0.value.at ?? .distantPast) > ($1.value.at ?? .distantPast) }.prefix(Self.maxThreads).map { ($0.key, $0.value) })
            }
            threads = t
        }
        pickups = pickups?.filter { $0.value > filedCutoff }
        receipts = receipts?.filter { $0.value > filedCutoff }
        if filed.count > Self.maxFiled { filed = Dictionary(uniqueKeysWithValues: filed.sorted { $0.value > $1.value }.prefix(Self.maxFiled).map { ($0.key, $0.value) }) }
    }

    /// The sender pairing that confirmed this address. Each agent should have its own; when two share one, the one
    /// whose name the subject mentions, else the first (and its row warns).
    func trusted(sender: String, subject: String = "") -> EmailPairing? {
        let all = pairings.values.filter { $0.trust == .sender && $0.senders.contains(sender) }.sorted { $0.agent < $1.agent }
        if all.count > 1, let named = all.first(where: { subject.localizedCaseInsensitiveContains($0.name) }) { return named }
        return all.first
    }

    /// The pairing a mail that is not a valid update belongs to: by the address it came from, else the only one.
    func owner(ofSender sender: String) -> String? {
        if let p = pairings.values.sorted(by: { $0.agent < $1.agent }).first(where: { $0.senders.contains(sender) }) { return p.agent }
        return pairings.count == 1 ? pairings.keys.first : nil
    }
}

/// One sending address per agent (owner, 4 December 2026): agents are told apart by the address they send from, and
/// signed ones also by their key. A quiet warning, never a block, when an agent sends from one of the owner's main
/// addresses or shares its address with another agent.
public enum AgentMailSenders {
    public static let advice = "Give each agent its own address."
    public static let adviceHelp = "If two agents share one, Counterphase can't tell them apart. Signed agents are still told apart by their key, but a separate address keeps your own inbox yours."

    public struct Warning: Sendable, Hashable {
        public var line: String
        public var help: String
    }

    /// The warning for `agent`'s row, if any. `main` is the owner's connected account addresses (lower-case);
    /// `linked` the addresses of accounts the owner shares with this agent (Folders & use), where sending from the
    /// main address is expected: its mail is told apart per message there, so no warning.
    public static func warning(for agent: String, in pairings: [String: EmailPairing], main: Set<String>,
                               linked: Set<String> = []) -> Warning? {
        guard let me = pairings[agent], !me.senders.isEmpty else { return nil }
        let others = pairings.values.filter { $0.agent != agent && !Set($0.senders).isDisjoint(with: me.senders) }
            .sorted { $0.name < $1.name }
        if let other = others.first {
            let names = [me.name, other.name].sorted()
            let shared = me.senders.first { other.senders.contains($0) } ?? ""
            if me.trust == .signed {
                return Warning(line: "Shares its address with \(other.name). Signed, so Counterphase can still tell it apart.",
                               help: "\(names[0]) and \(names[1]) both send from \(shared). \(adviceHelp)")
            }
            return Warning(line: "\(names[0]) and \(names[1]) send from the same address. Updates may be filed under the wrong agent.",
                           help: "Both send from \(shared). \(advice) \(adviceHelp)")
        }
        if let own = me.senders.first(where: { main.contains($0) && !linked.contains($0) }) {
            return Warning(line: me.trust == .signed ? "Sends from your main address. Signed, so it is still told apart." : "Sends from your main address.",
                           help: "\(me.name) sends from \(own), one of your connected accounts. \(advice) \(adviceHelp)")
        }
        return nil
    }
}

/// One synced inbox mail as the intake reads it. Nothing of it is kept but its id.
public struct AgentMail: Sendable, Hashable {
    public var id: Int64
    /// Its Message-ID: an unsigned update without an event id is known by it.
    public var messageID: String
    public var subject: String
    /// Lower-case address.
    public var sender: String
    public var text: String
    /// The raw header section (for the provider's Authentication-Results); empty when the raw mail is not stored.
    public var headers: String
    /// The sender is one of the owner's own addresses (Hermes through Himalaya, or a dot through the owner's Gmail).
    public var fromOwnAddress: Bool

    /// The receiving account's provider host (for matching Authentication-Results authserv-id).
    public var accountHost: String?
    /// It answers one of the owner's own messages to the agent (its In-Reply-To or References name one): an answer to
    /// what the owner asked, never held as a quiet update.
    public var answersOwner = false
    /// The owner's own message it answers (Message-ID without brackets, lower case): its In-Reply-To when that is one of
    /// them, else the newest of its References that is. The Agents page shows the answer right under that message.
    public var answers: String?

    /// The owner's message among `sent` this mail replies to, if any (`answers`).
    public func ownerMessage(in sent: Set<String>) -> String? {
        var inReplyTo: [String] = [], references: [String] = []
        var current: String?
        func take(_ c: String) {
            if c.lowercased().hasPrefix("in-reply-to:") { inReplyTo += Self.ids(in: c) } else { references += Self.ids(in: c) }
        }
        for line in headers.components(separatedBy: .newlines) {
            if line.first == " " || line.first == "\t" {
                if current != nil { current! += " " + line }
                continue
            }
            if let c = current { take(c) }
            let lower = line.lowercased()
            current = lower.hasPrefix("in-reply-to:") || lower.hasPrefix("references:") ? line : nil
        }
        if let c = current { take(c) }
        return inReplyTo.first { sent.contains($0) } ?? references.last { sent.contains($0) }
    }

    /// Message-IDs (without brackets, lower case) its In-Reply-To and References headers name.
    public var threadIDs: Set<String> {
        var ids: Set<String> = []
        var current: String?
        for line in headers.components(separatedBy: .newlines) {
            if line.first == " " || line.first == "\t" {
                if current != nil { current! += " " + line }
                continue
            }
            if let c = current { ids.formUnion(Self.ids(in: c)) }
            let lower = line.lowercased()
            current = lower.hasPrefix("in-reply-to:") || lower.hasPrefix("references:") ? line : nil
        }
        if let c = current { ids.formUnion(Self.ids(in: c)) }
        return ids
    }

    static func ids(in header: String) -> [String] {
        header.split(separator: "<").dropFirst().compactMap { part in
            part.split(separator: ">", maxSplits: 1).first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        }
    }

    public init(id: Int64, messageID: String = "", subject: String, sender: String, text: String, headers: String = "",
                fromOwnAddress: Bool = false, accountHost: String? = nil) {
        self.id = id; self.messageID = messageID; self.subject = subject; self.sender = sender.lowercased(); self.text = text
        self.headers = headers; self.fromOwnAddress = fromOwnAddress; self.accountHost = accountHost
    }

    /// The header section of a raw message: up to the first blank line, at most 64 KB.
    public static func headerSection(_ raw: Data) -> String {
        let text = String(decoding: raw.prefix(64 * 1024), as: UTF8.self)
        if let r = text.range(of: "\r\n\r\n") ?? text.range(of: "\n\n") { return String(text[..<r.lowerBound]) }
        return text
    }
}

public struct AgentMailReport: Sendable, Hashable {
    public var drain = PushDrainReport()
    /// Mail to file away (archive, never list). Includes mail filed on an earlier pass that is still in the inbox.
    public var filed: [Int64] = []
    /// Valid updates that were used.
    public var accepted = 0
    /// Of those, unsigned ones trusted by their address.
    public var trustedBySender = 0
    /// Valid copies of an update already used: filed, not shown again.
    public var duplicates = 0
    /// Mail left alone, with why (agent id: reason), for the tests and the row's hover.
    public var refused: [String] = []
    /// Signed agents whose public key came by email, in answer to a set-up sent by email, and was pinned.
    public var pinned: [String] = []
    /// Open requests an agent's correction withdrew (row ids; AgentMailCorrections.swift).
    public var withdrawn: [String] = []
    /// The set-up's format example sent back by an agent: never shown.
    public var examples = 0
    /// The owner's messages an agent said it picked up ("received"), by Message-ID.
    public var pickups: [String] = []
    public init() {}
}

// MARK: - The engine

extension PushInboxEngine {
    /// The Keychain entry (through `token`/`setToken`) that pins an agent's public key: "ed25519:<base64>".
    public static func mailKeyID(_ agent: String) -> String { agent + ".mail-key" }

    /// The pinned public key.
    public func pinnedKey(_ agent: String) -> Data? {
        guard let v = token(Self.mailKeyID(agent)), v.hasPrefix("ed25519:") else { return nil }
        return AgentMailTransport.publicKey(base64: String(v.dropFirst(8)))
    }

    /// Starts an email pairing. Nothing secret is made here: a signed agent makes its own key pair and only its public
    /// key is pinned (`pinKey`); a sender pairing is trusted by the `senders` the owner confirmed. Replaces an earlier
    /// pairing of the same agent and forgets its key.
    public func pairEmail(agent: String, name: String, address: String, account: String?, via: EmailPairing.Via,
                          trust: EmailPairing.Trust = .signed, senders: [String] = []) throws {
        try gate.run {
            if trust == .sender, senders.isEmpty { throw AgentEnvelopeError("say which address it writes from") }
            try? setToken(Self.mailKeyID(agent), nil)
            var book = EmailPairingBook.load(from: store)
            book.pairings[agent] = EmailPairing(agent: agent, name: name, address: address, account: account, via: via, trust: trust,
                                                senders: senders, requested: now())
            book.held[agent] = nil
            var registry = PushRegistry.load(from: store)
            if registry.agents[agent]?.state == .declined { registry.agents[agent] = nil }       // set up again after Not now
            do {
                try book.save(to: store)
                try registry.save(to: store)
            } catch {
                throw AgentEnvelopeError("the set-up couldn't be saved")
            }
        }
    }

    /// Notes the Send to agent request whose reply carries the agent's public key.
    public func noteSetupSend(_ agent: String, send: String) {
        gate.run {
            var book = EmailPairingBook.load(from: store)
            guard book.pairings[agent] != nil else { return }
            book.pairings[agent]?.setupSend = send
            try? book.save(to: store)
        }
    }

    /// Notes the set-up emailed to the agent: its revision and Message-ID; `update` when it was re-sent for a new version.
    public func noteSetupMailed(_ agent: String, revision: Int, messageID: String?, update: Bool) {
        gate.run {
            var book = EmailPairingBook.load(from: store)
            guard var p = book.pairings[agent] else { return }
            p.setupRevision = revision
            if p.setupMessageID == nil { p.setupMessageID = messageID }
            if update { p.instructionsUpdated = now() } else { p.setupMailed = now() }
            book.pairings[agent] = p
            try? book.save(to: store)
        }
    }

    /// Pins a signed agent's public key (read back from the Keychain) and returns its fingerprint.
    @discardableResult
    public func pinKey(_ agent: String, publicKey: Data) throws -> String {
        try gate.run {
            guard AgentMailTransport.publicKey(base64: publicKey.base64EncodedString()) != nil else { throw AgentEnvelopeError("that is not an Ed25519 public key") }
            var book = EmailPairingBook.load(from: store)
            guard book.pairings[agent]?.trust == .signed else { throw AgentEnvelopeError("it isn't waiting for a key") }
            let value = "ed25519:" + publicKey.base64EncodedString()
            do { try setToken(Self.mailKeyID(agent), value) } catch { throw AgentEnvelopeError("the Keychain didn't save its key") }
            guard token(Self.mailKeyID(agent)) == value else { throw AgentEnvelopeError("the Keychain didn't keep its key") }
            let fp = AgentMailTransport.fingerprint(publicKey)
            book.pairings[agent]?.fingerprint = fp
            do { try book.save(to: store) } catch {
                try? setToken(Self.mailKeyID(agent), nil)
                throw AgentEnvelopeError("its key couldn't be saved")
            }
            return fp
        }
    }

    /// The set-up never happened (the request did not go out): the pairing goes, as if it had not started.
    public func cancelEmail(_ agent: String) {
        gate.run {
            var book = EmailPairingBook.load(from: store)
            guard book.pairings.removeValue(forKey: agent) != nil else { return }
            book.held[agent] = nil
            try? book.save(to: store)
            try? setToken(Self.mailKeyID(agent), nil)
        }
    }

    /// Removes an email pairing and its pinned key (Not now, Disconnect).
    func dropEmailPairing(_ agent: String) {
        var book = EmailPairingBook.load(from: store)
        let had = book.pairings.removeValue(forKey: agent) != nil || book.held.removeValue(forKey: agent) != nil
        if had { try? book.save(to: store) }
        try? setToken(Self.mailKeyID(agent), nil)
    }

    /// One pass over synced mail. Returns what to file away and what changed; saves before it returns.
    @discardableResult
    public func receive(mail: [AgentMail]) -> AgentMailReport { gate.run { receiveLocked(mail) } }

    func receiveLocked(_ mail: [AgentMail]) -> AgentMailReport {
        var out = AgentMailReport()
        var book = EmailPairingBook.load(from: store)
        guard !book.pairings.isEmpty || !book.filed.isEmpty else { return out }
        var registry = PushRegistry.load(from: store)
        var statusBook = PushStatusBook.load(from: store)
        var judged = PushJudgements.load(from: store)
        let t = now()
        var bookChanged = false
        // An echo of an earlier set-up's example still open from before this check (Muse's "Approve the draft to Sam").
        for (k, row) in statusBook.rows where row.state == .needsYou && book.pairings[row.owner] != nil
            && AgentSetupExample.isLegacyEcho(row.askText ?? row.line) {
            statusBook.rows[k] = nil
            out.withdrawn.append(k)
            out.drain.statusesChanged = true
        }
        let keys: [(EmailPairing, Data)] = book.pairings.values.sorted { $0.agent < $1.agent }
            .compactMap { p in p.trust == .signed ? pinnedKey(p.agent).map { (p, $0) } : nil }
        /// Signed agents by their sending address first, then by key: the key decides, the address only orders the tries.
        func keysFor(_ sender: String) -> [(EmailPairing, Data)] {
            keys.filter { $0.0.senders.contains(sender) } + keys.filter { !$0.0.senders.contains(sender) }
        }

        func problem(_ agent: String?, _ why: String) {
            out.refused.append("\(agent ?? "?"): \(why)")
            guard let agent, var p = book.pairings[agent] else { return }
            p.problemAt = t
            p.problem = why
            book.pairings[agent] = p
            bookChanged = true
        }

        /// A valid update: the mail is filed ONLY when the agent is approved (or signed with a pinned key);
        /// unsigned notices stay visible in Mail until pairing approval (Slice E).
        func take(_ m: AgentMail, _ event: AgentMailEvent, pairing original: EmailPairing, trusted: Bool) {
            var pairing = original
            var event = event
            // The set-up text's own example, echoed back (7 December 2026): filed like an update, never shown.
            if AgentSetupExample.isEcho(event) {
                out.examples += 1
                out.refused.append("\(pairing.agent): the set-up's example, ignored")
                if registry.agents[pairing.agent]?.state == .allowed || pairing.trust == .signed {
                    book.filed[String(m.id)] = t
                    out.filed.append(m.id)
                    bookChanged = true
                }
                return
            }
            // "Got it" in the thread of the owner's message (set-up revision 6): a receipt on that message, never an
            // item. Filed like an update once the agent is allowed; outside such a thread it is dropped the same way.
            if event.status == .received {
                let approved = registry.agents[pairing.agent]?.state == .allowed || pairing.trust == .signed
                if approved {
                    book.filed[String(m.id)] = t
                    out.filed.append(m.id)
                }
                if let owner = m.answers, approved {
                    book.pickups = book.pickups ?? [:]
                    if book.pickups?[owner] == nil { book.pickups?[owner] = t }
                    if let mid = NewMessageRequest.cleanID(m.messageID) {
                        book.receipts = book.receipts ?? [:]
                        book.receipts?[mid] = t
                    }
                    out.pickups.append(owner)
                } else {
                    out.refused.append("\(pairing.agent): a received note outside the thread of your message, ignored")
                }
                bookChanged = true
                return
            }
            // An update answering the owner's own message is what the owner asked for: done, never a quiet fyi.
            if m.answersOwner, event.status == .fyi { event.status = .done }
            var e = AgentMailNotice.envelope(event, as: pairing, mail: m, now: t)
            let isApproved = registry.agents[e.agent]?.state == .allowed || pairing.trust == .signed
            if isApproved {
                book.filed[String(m.id)] = t
                out.filed.append(m.id)
                bookChanged = true
            }
            if pairing.trust == .signed, !m.sender.isEmpty, !pairing.senders.contains(m.sender) { pairing.senders.append(m.sender) }
            let seenKey = pairing.agent + ":" + e.id
            if book.seen[seenKey] != nil {
                out.duplicates += 1
                out.refused.append("\(pairing.agent): \(e.id) was used already")
                book.pairings[pairing.agent] = pairing
                bookChanged = true
                return
            }
            book.seen[seenKey] = t
            // A correction ("please ignore the draft to Sam, it was not real") withdraws the open request it names; with
            // nothing left for the owner to do, it arrives as a quiet update rather than another Needs you.
            if registry.agents[e.agent]?.state == .allowed || pairing.trust == .signed {
                let gone = AgentMailCorrection.withdraw(from: &statusBook, agent: e.agent, except: e.id,
                                                        title: event.title ?? AgentMailNotice.subjectTitle(m.subject), summary: event.summary)
                if !gone.isEmpty {
                    out.withdrawn += gone
                    out.drain.statusesChanged = true
                    if event.status == .needsMe {
                        event.status = .fyi
                        e = AgentMailNotice.envelope(event, as: pairing, mail: m, now: t)
                    }
                }
            }
            if let mid = NewMessageRequest.cleanID(m.messageID) {
                book.threads = book.threads ?? [:]
                book.threads?[seenKey] = AgentEmailThread(messageID: mid, subject: m.subject, at: t, answers: m.answers)
            }
            bookChanged = true
            pairing.lastUpdate = t
            pairing.problem = nil
            pairing.problemAt = nil
            book.pairings[pairing.agent] = pairing
            out.accepted += 1
            if trusted { out.trustedBySender += 1 }
            let before = Set(statusBook.rows.keys)

            switch registry.agents[e.agent]?.state {
            case .allowed?:
                proved(e.agent, registry: &registry)
                let rec = registry.agents[e.agent]!
                apply(e, name: rec.name, kind: rec.agentKind, book: &statusBook, judged: &judged, report: &out.drain)
            case .pending?:
                holdMail(e, book: &book, registry: &registry, report: &out.drain)
            case .declined?, nil:
                if pairing.trust == .signed {
                    // The owner pinned its key: the first signed update completes the pairing.
                    var rec = PushRecordForMail.record(e, pairing: pairing, now: t)
                    rec.state = .allowed
                    rec.allowed = t
                    rec.verified = t
                    registry.agents[e.agent] = rec
                    if rec.agentKind == .personal {
                        do { try pair(rec) } catch { out.drain.failure = "Counterphase couldn't add \(rec.name) to your agents." }
                    }
                    apply(e, name: rec.name, kind: rec.agentKind, book: &statusBook, judged: &judged, report: &out.drain)
                    out.drain.asking.append(e.agent)          // a new agent: the runtime refreshes its rows
                } else {
                    registry.agents[e.agent] = PushRecordForMail.record(e, pairing: pairing, now: t)
                    out.drain.asking.append(e.agent)
                    holdMail(e, book: &book, registry: &registry, report: &out.drain)
                }
            }
            // A row it made says on hover how it was trusted.
            if trusted {
                for (k, row) in statusBook.rows where row.owner == e.agent && (!before.contains(k) || row.request == e.id) {
                    AgentMailNotice.mark(&statusBook, agent: e.agent, id: row.request ?? e.id, key: k)
                }
            }
        }

        for m in mail.sorted(by: { $0.id < $1.id }) {
            if book.filed[String(m.id)] != nil { out.filed.append(m.id); continue }      // filed before; still in the inbox
            // Only "[Counterphase] …" mail is an update; anything else from the same address stays ordinary mail.
            guard AgentMailTransport.isUpdateSubject(m.subject) else { continue }
            // A normal reply quotes the mail it answers below the update (Muse, 7 December 2026): the update is read from
            // what the agent wrote, above any quote or signature; a signed block may still be found anywhere.
            let own = AgentMailBody.own(m.text)
            let block = AgentMailTransport.block(in: own) ?? AgentMailTransport.block(in: m.text)
            // Signed: the exact bytes between the fence lines, checked with each pinned key.
            if let block, let sig = block.signature {
                guard let (pairing, _) = keysFor(m.sender).first(where: { AgentMailTransport.verify(block.payload, signature: sig, publicKey: $0.1) }) else {
                    problem(book.owner(ofSender: m.sender), keys.isEmpty ? "no key is pinned yet" : "signature does not match")
                    continue
                }
                switch AgentMailTransport.signedEvent(block.payload) {
                case .failure(let r): problem(pairing.agent, "unreadable: \(r.reason)")
                case .success(let event):
                    if let why = AgentMailTransport.timeProblem(event.date, now: t) { problem(pairing.agent, why); continue }
                    take(m, event, pairing: pairing, trusted: false)
                }
                continue
            }
            if block?.badSignatureLine == true { problem(book.owner(ofSender: m.sender), "its signature line can't be read"); continue }
            // The answer to a set-up sent by email: a signed agent waiting for its key, writing from the address the owner
            // gave, with the provider's check passing, replies with its public key. Pinned once, as Set up for me does.
            if block == nil, let waiting = book.pairings.values.sorted(by: { $0.agent < $1.agent })
                .first(where: { $0.trust == .signed && $0.fingerprint == nil && $0.senders.contains(m.sender) }),
               let found = AgentMailTransport.publicKey(fromReply: m.text) {
                let verdict = AgentMailAuth.check(headers: m.headers, sender: m.sender, accountHost: m.accountHost, ownAddress: m.fromOwnAddress)
                if case .fail(let why) = verdict { problem(waiting.agent, why); continue }
                guard AgentMailTransport.fingerprintAgrees(found.fingerprint, key: found.key) else {
                    problem(waiting.agent, "the fingerprint it gave doesn't match its key"); continue
                }
                let value = "ed25519:" + found.key.base64EncodedString()
                guard (try? setToken(Self.mailKeyID(waiting.agent), value)) != nil, token(Self.mailKeyID(waiting.agent)) == value else {
                    problem(waiting.agent, "the Keychain didn't keep its key"); continue
                }
                book.pairings[waiting.agent]?.fingerprint = AgentMailTransport.fingerprint(found.key)
                book.pairings[waiting.agent]?.problem = nil
                book.filed[String(m.id)] = t
                out.filed.append(m.id)
                out.pinned.append(waiting.agent)
                bookChanged = true
                continue
            }
            // Trusted by its address: an unsigned update from a sender the owner confirmed, with the provider's check passing.
            guard let pairing = book.trusted(sender: m.sender, subject: m.subject) else {
                if let a = book.owner(ofSender: m.sender) { problem(a, "unsigned") }
                continue
            }
            let verdict = AgentMailAuth.check(headers: m.headers, sender: m.sender, accountHost: m.accountHost, ownAddress: m.fromOwnAddress)
            if case .fail(let why) = verdict { problem(pairing.agent, why); continue }
            let event = AgentMailBody.unsignedEvent(own: own, full: m.text)
                ?? (m.answersOwner ? AgentMailBody.plainEvent(from: own) : nil)
            guard let event else { problem(pairing.agent, "no status found in it"); continue }
            if event.createdAt != nil, let why = AgentMailTransport.timeProblem(event.date, now: t) { problem(pairing.agent, why); continue }
            take(m, event, pairing: pairing, trusted: true)
        }

        book.trim(now: t)
        if !out.drain.posts.isEmpty { judged.trim() }
        do {
            // Write update state first, then replay + filed records, all in one atomic SQLite transaction so an update
            // can never be lost while its email is marked filed/archived (S5, 5 December 2026).
            try Self.commitMailPass(store: store,
                                    registry: registry,
                                    statusBook: out.drain.statusesChanged ? statusBook : nil,
                                    judged: !out.drain.posts.isEmpty ? judged : nil,
                                    book: (bookChanged || !out.filed.isEmpty) ? book : nil)
        } catch {
            out.accepted = 0
            out.trustedBySender = 0
            out.duplicates = 0
            out.filed = []
            out.drain.statusesChanged = false
            out.drain.posts = []
            out.drain.asking = []
            out.drain.failure = "Counterphase couldn't save what agents emailed; it tries again on the next sync."
        }
        return out
    }

    static func commitMailPass(store: CounterphaseStore, registry: PushRegistry, statusBook: PushStatusBook?,
                               judged: PushJudgements?, book: EmailPairingBook?) throws {
        let encoder = JSONEncoder()
        func encode<T: Encodable>(_ value: T) throws -> String {
            String(decoding: try encoder.encode(value), as: UTF8.self)
        }
        let regJSON = try encode(registry)
        let statusJSON = try statusBook.map(encode)
        let judgedJSON = try judged.map(encode)
        let bookJSON = try book.map(encode)
        try store.db.write { db in
            try db.execute(sql: "INSERT OR REPLACE INTO setting(key, value) VALUES (?, ?)", arguments: [PushRegistry.key, regJSON])
            if let statusJSON {
                try db.execute(sql: "INSERT OR REPLACE INTO setting(key, value) VALUES (?, ?)", arguments: [PushStatusBook.key, statusJSON])
            }
            if let judgedJSON {
                try db.execute(sql: "INSERT OR REPLACE INTO setting(key, value) VALUES (?, ?)", arguments: [PushJudgements.key, judgedJSON])
            }
            if let bookJSON {
                try db.execute(sql: "INSERT OR REPLACE INTO setting(key, value) VALUES (?, ?)", arguments: [EmailPairingBook.key, bookJSON])
            }
        }
    }

    /// A valid update from an agent waiting for Allow: kept in the pairing book (not in a folder another process could
    /// write to), the newest `maxHeld`.
    func holdMail(_ e: AgentEnvelope, book: inout EmailPairingBook, registry: inout PushRegistry, report: inout PushDrainReport) {
        guard let data = try? e.encoded() else { return }
        var list = book.held[e.agent] ?? []
        list.append(data)
        if list.count > Self.maxHeld { list.removeFirst(list.count - Self.maxHeld) }
        book.held[e.agent] = list
        registry.agents[e.agent]?.held = list.count
        report.held += 1
    }

    /// Allow for an agent that emails: nothing is minted or left in grants/. What it held (checked on arrival) is shown.
    func allowEmailLocked(_ agent: String, reviewed: String?) -> PushDrainReport {
        var report = PushDrainReport()
        var registry = PushRegistry.load(from: store)
        guard var rec = registry.agents[agent], rec.state == .pending else {
            report.failure = "Nothing from \(agent) waits for an answer."
            return report
        }
        rec.state = .allowed
        rec.allowed = now()
        rec.verified = now()
        rec.held = 0
        registry.agents[agent] = rec
        do { try registry.save(to: store) } catch {
            report.failure = "Couldn't allow \(rec.name): its answer couldn't be saved. Try Allow again."
            return report
        }
        do { if rec.agentKind == .personal { try pair(rec) } } catch {
            rec.state = .pending
            registry.agents[agent] = rec
            try? registry.save(to: store)
            report.failure = "Couldn't allow \(rec.name): it couldn't be added to your agents. Try Allow again."
            return report
        }
        var mailBook = EmailPairingBook.load(from: store)
        let trusted = mailBook.pairings[agent]?.trust == .sender
        var book = PushStatusBook.load(from: store)
        var judged = PushJudgements.load(from: store)
        for data in mailBook.held[agent] ?? [] {
            guard case .success(let e) = AgentEnvelopeCheck.decode(data), e.agent == agent else { continue }
            apply(e, name: rec.name, kind: rec.agentKind, book: &book, judged: &judged, report: &report)
            if trusted { AgentMailNotice.mark(&book, agent: agent, id: e.id) }
        }
        mailBook.held[agent] = nil
        try? mailBook.save(to: store)
        try? book.save(to: store)
        judged.trim()
        try? judged.save(to: store)
        report.statusesChanged = true
        return report
    }
}

/// An update by email as the app's own envelope, so it goes where the inbox folder's do. Updates are information:
/// no hand-over id, no options to answer, https links only. Unsigned ones say so on hover.
public enum AgentMailNotice {
    public static let trustNote = "Unsigned: trusted by its address"

    /// needs_me → needs input (Needs you), done → done, fyi → update. The id is its event id, else one made from the
    /// mail's Message-ID (a resent copy of the same mail is not shown twice).
    static func envelope(_ ev: AgentMailEvent, as pairing: EmailPairing, mail: AgentMail, now: Date) -> AgentEnvelope {
        let kind: AgentPushKind = switch ev.status {
        case .needsMe: .needsInput
        case .done: .done
        case .fyi, .received: .update
        }
        // Its own title, else the subject: never the summary, which stays the body (the line-writer reads it).
        let subject = subjectTitle(mail.subject)
        let title = ev.title ?? (subject.isEmpty ? AgentUpdateLine.fallback(title: "", kind: ev.status == .needsMe ? "needs_input" : ev.status.rawValue, agent: pairing.name) : subject)
        let readable = ev.readableText
        var body: String? = readable == title ? nil : readable
        if let deadline = ev.deadline, let d = AgentEnvelopeDates.parse(deadline) {
            body = (body.map { $0 + "\n\n" } ?? "") + "Deadline: " + AgentEnvelopeDates.iso(d)
        }
        if let b = body, b.unicodeScalars.count > AgentEnvelopeLimits.body {
            body = String(String.UnicodeScalarView(b.unicodeScalars.prefix(AgentEnvelopeLimits.body)))
        }
        let options: [AgentPushOption]? = ev.status == .needsMe ? ev.options?.enumerated().map { i, label in
            AgentPushOption(id: "opt-\(i + 1)", label: label)
        } : nil
        let id = ev.eventID ?? messageID(mail)
        let post = AgentEnvelopePost(kind: kind, title: String(String.UnicodeScalarView(title.unicodeScalars.prefix(AgentEnvelopeLimits.title))),
                                     body: body, link: ev.link, options: options)
        return AgentEnvelope(agent: pairing.agent, name: pairing.name, event: .post, id: id,
                             ts: AgentEnvelopeDates.iso(ev.date ?? now), post: post)
    }

    /// "mid-<24 hex>" from the Message-ID (else the mail's own id).
    static func messageID(_ m: AgentMail) -> String {
        let source = m.messageID.isEmpty ? "mail-\(m.id)" : m.messageID
        return messageID(raw: source)
    }

    static func messageID(raw source: String) -> String {
        "mid-" + SHA256.hash(data: Data(source.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    /// "[Counterphase] Flight moved" → "Flight moved", "Re: [Counterphase] Flight moved" → "Flight moved".
    static func subjectTitle(_ subject: String) -> String {
        AgentMailTransport.cleanSubject(subject)
    }

    /// The row an unsigned update made (or the one keyed `key`) carries the trust note.
    static func mark(_ book: inout PushStatusBook, agent: String, id: String, key: String? = nil) {
        for (k, var row) in book.rows where k == key || (row.owner == agent && row.request == id) {
            row.trust = trustNote
            book.rows[k] = row
        }
    }
}

enum PushRecordForMail {
    /// A registry record for an agent first heard of by email.
    static func record(_ e: AgentEnvelope, pairing: EmailPairing, now: Date) -> PushAgentRecord {
        var rec = PushAgentRecord(id: e.agent, name: pairing.name, firstSeen: now)
        rec.kind = AgentKind.of(agent: e.agent) == .coding ? .coding : .personal
        return rec
    }
}

// MARK: - Remote agents

/// Is an agent on this Mac or on another computer. Remote agents send updates by email and are never shown a Mac path.
public enum AgentRemote {
    /// Names that mean this Mac: loopback, and its own host name (with or without .local).
    public static func localNames(_ hostName: String) -> Set<String> { localNames([hostName]) }

    /// The same for several names of this Mac; by default its host name and its Bonjour name, read once.
    public static func localNames(_ hostNames: [String] = AgentRemote.hostNames) -> Set<String> {
        var out: Set<String> = ["localhost", "::1", "[::1]"]
        for name in hostNames {
            let h = name.lowercased()
            let bare = h.hasSuffix(".local") ? String(h.dropLast(6)) : h
            if !bare.isEmpty { out.insert(bare); out.insert(bare + ".local") }
        }
        return out
    }

    /// This Mac's own names, read once without touching the network. Never ProcessInfo's host name or NSHost:
    /// they resolve the name with DNS and multicast DNS, which blocks the main thread for seconds and makes macOS ask
    /// for local network access on a fresh install (beta test, 5 December 2026).
    public static let hostNames: [String] = {
        var names: [String] = []
        var buf = [CChar](repeating: 0, count: 256)
        if gethostname(&buf, buf.count) == 0 {
            let bytes = buf.prefix(while: { $0 != 0 }).map(UInt8.init(bitPattern:))
            names.append(String(decoding: bytes, as: UTF8.self))
        }
        if let local = SCDynamicStoreCopyLocalHostName(nil) as String? { names.append(local) }
        return names.filter { !$0.isEmpty }
    }()

    /// The address is this Mac: loopback (127.0.0.0/8, ::1, localhost) or its own name.
    public static func isThisMac(_ url: URL, localNames: Set<String> = localNames()) -> Bool {
        let host = (url.host(percentEncoded: false) ?? "").lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if host.isEmpty { return false }
        if host == "::1" || localNames.contains(host) { return true }
        let parts = host.split(separator: ".")
        return parts.count == 4 && parts[0] == "127" && parts.allSatisfy { Int($0) != nil }
    }

    /// An agent is remote when its Runs API address is not this Mac, or (with no address) when it is Hermes or another
    /// agent that pushes and its folder is not on this Mac. Coding agents with a hand-over link are on this Mac.
    public static func isRemote(dispatch: [DispatchConnection], known: KnownAgent?, onThisMac: Bool,
                                localNames: Set<String> = localNames()) -> Bool {
        if let c = dispatch.first { return !isThisMac(c.baseURL, localNames: localNames) }
        guard let known else { return false }
        return known.handoff == nil && known.pushID != nil && !onThisMac
    }
}

// MARK: - The setup request

/// The words a remote agent is given. Nothing secret: a signed agent makes its own key pair and replies with the public
/// half; an agent trusted by its address needs no key at all.
public enum AgentMailSetup {
    /// The first line, which is also the request's title in Sent to agents.
    public static let title = "Set up Counterphase updates by email"
    /// The instructions' revision. Bump it whenever the set-up text changes in a way agents should act on: paired email
    /// agents are then sent the new text once (`AgentSetupMail`). 2: owner messages by email, and filing (7 December
    /// 2026). 3: why and where to check for the owner's messages, answer each by email in its thread, never only in
    /// another app (7 December 2026; Muse had answered in WhatsApp). 4: the same text, bumped because an earlier build already used 3 for a shorter version.
    /// 5: filing is optional (Counterphase tidies the accounts it is connected to; Muse cannot manage Gmail labels), the
    /// body starts with the JSON line and anything after it is ignored (a normal reply works), and the example is marked
    /// (7 December 2026). 6: when it picks up one of the owner's messages, a one-line "received" update in that thread
    /// first (shown as "Muse picked it up" on the owner's message, never as an item; 7 December 2026).
    public static let revision = 6
    /// Why the agent checks its mail, and where (7 December 2026): Counterphase reaches it only by email, and files
    /// those emails, unread, out of the inbox into the Counterphase label or folder.
    public static let checkLine = "My messages come only by email through Counterphase, with [Counterphase] in the subject; nothing else tells you they arrived. So check your mail regularly (every 5 to 15 minutes, or each time you run): the inbox and the 'Counterphase' label or folder, where they are filed unread."
    /// How the agent answers them: by email, in the thread, never only elsewhere.
    /// The receipt (revision 6): a one-line "received" update in the thread as soon as it picks a message up.
    public static let answerLine = "When you pick one up, reply at once in its thread with status \"received\" and one line (\"Got it, working on it\"). Then answer it by email in the same thread, in the update format above. Never answer only in another app or chat (such as WhatsApp): Counterphase sees only this thread."
    /// How the owner's messages reach the agent (AgentEmailSend.swift) and how it answers them.
    public static let ownerMessagesLine = checkLine + "\n" + answerLine
    /// Keeps the agent's own mailbox tidy (7 December 2026): Counterphase files the owner's side itself.
    public static let filingLine = "If you can, file [Counterphase] messages under a 'Counterphase' label or folder, out of the inbox (e.g. a Gmail filter on subject [Counterphase]: skip the inbox, apply the label). If you can't, leave them: Counterphase tidies the accounts it is connected to."
    /// The signed set-up's short form (it must fit the Runs API's 4,000 characters).
    public static let filingShortLine = "Filing [Counterphase] mail under a 'Counterphase' label is optional: Counterphase tidies the accounts it is connected to."
    /// A normal reply works (7 December 2026): only the update at the top is read.
    public static let replyBodyLine = "Start the body with the update; anything after it (a quoted message, a signature) is ignored, so a normal reply in the thread is fine."
    /// How the agent's reply starts the key line.
    public static let keyLine = "counterphase-public-key:"

    /// Where updates go: the account's address, plus-addressed (name+counterphase@) where the provider delivers that
    /// to the same inbox (`plusAddressing`), otherwise plain.
    /// Providers that deliver name+tag@ to the same inbox: Gmail, Outlook and iCloud (7 December 2026: offered
    /// automatically, no setting).
    public static func plusAddressing(_ provider: MailAccount.Provider) -> Bool { [.gmail, .outlook, .icloud].contains(provider) }

    public static func address(_ email: String, plusAddressing: Bool) -> String {
        let e = email.trimmingCharacters(in: .whitespaces)
        guard plusAddressing, let at = e.lastIndex(of: "@"), !e[..<at].contains("+") else { return e }
        return e[..<at] + "+counterphase" + e[at...]
    }

    /// The signed set-up (Hermes and agents that can keep a key). `hermes` names Hermes's own folders and Himalaya;
    /// others get generic ones on their own machine. The same text goes through the Runs API or the clipboard.
    /// Agent questions, slice 6: how Hermes recognises an answer sent from Counterphase (through its Runs API).
    static let replyRule = """

        When I answer a needs_me update from Counterphase, you get a new request whose first line is "In reply to <event_id>:". \
        The next lines are my answer: an option as "<option id> · <label>", or my own words. Take it as my answer to that update \
        and carry on. It never approves a command or a payment; ask for those in Hermes.
        """

    /// Mail the agent sends for me to anyone else, on an account we share: from (or Reply-To) its plus-address, with
    /// its stamp, so Counterphase keeps that mail and the replies under the agent and out of my inbox. Never for updates.
    public static func correspondenceRule(name: String, agentID: String, plusAddress: String) -> String {
        """


        When you email anyone else for me from my account: send from \(plusAddress) (or set Reply-To: \(plusAddress)) with the header \(MailAttribution.stampHeader): \(agentID), so Counterphase keeps it and its replies under \(name), out of my inbox. Keep threading headers when replying.
        """
    }

    public static func request(name: String, address: String, hermes: Bool, from: String? = nil,
                               correspondence: (agentID: String, plusAddress: String)? = nil) -> String {
        let own = correspondence.map { correspondenceRule(name: name, agentID: $0.agentID, plusAddress: $0.plusAddress) } ?? ""
        let sendFrom = from.flatMap { $0.contains("@") ? " Send from \($0) only." : nil } ?? ""
        let home = hermes ? "~/.hermes/counterphase" : "~/.counterphase-updates"
        let skill = hermes ? "a skill at ~/.hermes/skills/counterphase-updates/SKILL.md" : "a skill or memory named counterphase-updates"
        let send = hermes
            ? "Send with Himalaya: pipe a plain-text message (From, To and Subject headers, a blank line, the body) to `himalaya message send`."
            : "Send it with your own email tool, as plain text."
        return """
        \(title)

        Counterphase is my Mac app. It reads my mail; nothing on my Mac listens for you.

        1. Keep an Ed25519 key at \(home)/ed25519.pem (0600, outside Git); private key never leaves your machine.
        2. Create \(home)/send_update.py (core below) and \(skill) with these rules and command only (no credentials).
        3. Keep an outbox (\(home)/outbox/) so retries reuse event_id; mark sent once in Sent.
        4. Send only what needs attention: completions, decisions, failures/stalls, deadlines. No routine "still healthy" mail.

        Each update is one plain-text email to \(address).\(sendFrom)
        Subject: [Counterphase] <short title>
        Body:
        ```counterphase
        {"schema_version":1,"event_id":"<unique id>","created_at":"2026-12-10T12:00:00Z","status":"needs_me|done|fyi|received","title":"<up to 120>","summary":"<up to 4000>"}
        ```
        counterphase-sig: ed25519:<base64 signature of exact bytes between fence lines>
        Optional: "run_id", "deadline" (ISO 8601), "link" (https), "detail", "question", "options". One-line ASCII JSON. Updates never approve anything: I answer in \(hermes ? "Hermes" : "your app").\(hermes ? Self.replyRule : "")
        \(ownerMessagesLine)\(own)
        \(filingShortLine)
        Helper core (Python, cryptography):
        import json, base64, hashlib, pathlib
        from datetime import datetime, timezone
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives import serialization as s
        KEY = pathlib.Path("\(home)/ed25519.pem").expanduser()
        def key():
            if not KEY.exists():
                KEY.parent.mkdir(parents=True, exist_ok=True)
                KEY.write_bytes(Ed25519PrivateKey.generate().private_bytes(s.Encoding.PEM, s.PrivateFormat.PKCS8, s.NoEncryption()))
                KEY.chmod(0o600)
            return s.load_pem_private_key(KEY.read_bytes(), None)
        def public():
            raw = key().public_key().public_bytes(s.Encoding.Raw, s.PublicFormat.Raw)
            return base64.b64encode(raw).decode(), hashlib.sha256(raw).hexdigest()[:16]
        def body(ev):
            ev.setdefault("created_at", datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
            p = json.dumps(ev, separators=(",", ":"), ensure_ascii=True)
            sig = base64.b64encode(key().sign(p.encode())).decode()
            return "```counterphase\\n" + p + "\\n```\\ncounterphase-sig: ed25519:" + sig + "\\n"

        \(send)

        When set up, reply in this thread (keep [Counterphase] in subject) with these two lines and nothing secret:
        \(keyLine) ed25519:<public key, base64>
        fingerprint: <16 hex characters>
        """
    }

    /// The request for an assistant that cannot keep a key (a ChatGPT dot): no key, the subject and three status words.
    /// Counterphase trusts it by the address it writes from, checked by the mail provider.
    public static func senderRequest(name: String, address: String, from: String? = nil,
                                     correspondence: (agentID: String, plusAddress: String)? = nil,
                                     canReadMail: Bool = true) -> String {
        let own = correspondence.map { correspondenceRule(name: name, agentID: $0.agentID, plusAddress: $0.plusAddress) } ?? ""
        let sendFrom = from.flatMap { $0.contains("@") ? "Send from \($0)" : nil } ?? "Send it from the address you normally write to me from"
        let mailLoop = canReadMail ? "\n\n\(ownerMessagesLine) \(replyBodyLine)\(own)\n\(filingLine)" : "\(own)\n\n\(replyBodyLine)"
        return """
        Set up Counterphase updates by email

        Counterphase is my Mac app; it reads my mail. Please remember this for whenever you have something worth my attention.

        Send one email to \(address) with the subject "[Counterphase] <short title>". Start the body with one line of JSON; anything after it is ignored. The format (an example only: never send it as it is; Counterphase ignores "event_id":"\(AgentSetupExample.eventID)"):
        {"event_id":"<unique-event-id>","status":"needs_me","summary":"<one or two sentences: what you need from me>"}

        status is one of:
        - needs_me: you need a decision or action from me
        - done: something I asked for is finished
        - fyi: a short update I may want to know
        - received: you picked up my message (in its thread, one line)

        summary is one or two plain sentences. Optional: "title" (up to 120 characters), "detail", "question", "options" (short labels for needs_me), "link" (https), "event_id" (your own id for the update, so a resend is not shown twice). If an update was a mistake, send one that says so and names it: Counterphase withdraws it.

        \(sendFrom); Counterphase recognises \(name) by it. One email per update, a few a day at most unless I ask for more. No key is needed: never put passwords or keys in these emails. Mentioning an approval in an update never approves anything.\(mailLoop)
        """
    }
}
