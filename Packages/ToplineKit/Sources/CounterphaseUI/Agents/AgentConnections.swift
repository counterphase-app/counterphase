// One agent, one row (docs/proposals/2026-12-03-agent-setup.md, slice 1). Settings → Agents, onboarding and the shell
// see an agent as one `AgentConnection`, whatever records sit underneath: a Send to agent connection (Runs API), a
// paired personal agent (signed posts), a watched folder (activity), the hand-over link its app registered. Nothing is
// migrated: the rows are built from the records as they are, plus two small settings (the agents added without any
// record, and "These are the same agent" choices).
//
// Detection looks only at whether a folder exists under the real home and whether an app answers the agent's link
// (`HandoverLinkKind.probe`). It never opens a file, and never reads an MCP configuration.
//
// In the sandboxed build (checked 5 December 2026): the home comes from `getpwuid` (`DefaultFolders.realHome`), not
// `NSHomeDirectory()`, which is the app's container; and App Sandbox lets an app ask whether a path exists anywhere
// (`(allow file-read-metadata)` in the system's application.sb) while refusing to list or read it. So `~/.claude`,
// `~/.codex`, `~/.t3/userdata` and `~/.hermes` are found without any entitlement or folder grant. Should a system ever
// refuse even that, the home folder itself would not answer: `canSee` is then false, nothing is called "found" or
// "on another computer" on that evidence, and "Add an agent…" offers the known agents with a plain "couldn't check".

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch
import CounterphaseMail

// MARK: - Known agents

/// The agents Counterphase knows by name. Offered first in "Add an agent…" when found on this Mac.
public enum KnownAgent: String, Sendable, Hashable, CaseIterable, Identifiable, Codable {
    case claudeCode = "claude_code", codex, t3Code = "t3_code", hermes, antigravity

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .t3Code: "T3 Code"
        case .hermes: "Hermes"
        case .antigravity: "Antigravity CLI"
        }
    }

    public var symbol: String {
        switch self {
        case .claudeCode: "asterisk"
        case .codex: "chevron.left.forwardslash.chevron.right"
        case .t3Code: "rectangle.split.3x1"
        case .hermes: "paperplane"
        case .antigravity: "arrow.up.and.down.and.sparkles"
        }
    }

    /// The folder under the real home whose presence says the agent is on this Mac. Only its existence is checked.
    public var homeFolder: String {
        switch self {
        case .claudeCode: ".claude"
        case .codex: ".codex"
        case .t3Code: ".t3/userdata"
        case .hermes: ".hermes"
        // Its own state folder, so Gemini CLI's ~/.gemini alone never counts; "Set up for me" asks for ~/.gemini.
        case .antigravity: ".gemini/antigravity-cli"
        }
    }

    /// The folder Counterphase reads for activity, when the agent has one.
    public var watched: WatchedAgent? {
        switch self {
        case .claudeCode: .claudeCode
        case .codex: .codex
        case .t3Code: .t3Code
        case .hermes, .antigravity: nil
        }
    }

    /// Where Hand to agent (⇧A) opens it.
    public var handoff: HandoverTarget? {
        switch self {
        case .claudeCode: .claudeCode
        case .codex: .codex
        case .t3Code: .t3Code
        case .hermes, .antigravity: nil
        }
    }

    /// The links its app registers, in the order a hand-over tries them.
    public var links: [HandoverLinkKind] { handoff.map(HandoverLinks.plan) ?? [] }

    /// The hook snippet that reports approvals, when the agent has hooks.
    public var hook: AgentHooks.Agent? {
        switch self {
        case .claudeCode: .claudeCode
        case .codex: .codex
        case .t3Code, .hermes, .antigravity: nil
        }
    }

    /// The row key for this agent's name.
    public var key: String { AgentConnections.key(title) }

    public init?(key: String) {
        guard let a = Self.allCases.first(where: { $0.key == key }) else { return nil }
        self = a
    }

    public init?(_ target: HandoverTarget) {
        guard let a = Self.allCases.first(where: { $0.handoff == target }) else { return nil }
        self = a
    }
}

/// Is an agent on this Mac: its folder under the real home, or an app answering its link. Nothing is opened or read.
@MainActor
public struct AgentDetection {
    public var home: URL
    public var exists: @MainActor (String) -> Bool
    public var hasApp: @MainActor (URL) -> Bool
    /// The folder checks can see: the home folder itself answers. When false, a folder that "does not exist" only
    /// means Counterphase could not look.
    public var canSee: @MainActor () -> Bool

    public init(home: URL, exists: @escaping @MainActor (String) -> Bool, hasApp: @escaping @MainActor (URL) -> Bool,
                canSee: @escaping @MainActor () -> Bool = { true }) {
        self.home = home; self.exists = exists; self.hasApp = hasApp; self.canSee = canSee
    }

    /// The one path asked about for an agent: a folder, never a file inside it.
    public func path(_ agent: KnownAgent) -> String { home.appending(path: agent.homeFolder, directoryHint: .isDirectory).path }

    /// Its hand-over link has a handler (the app is installed).
    public func installed(_ agent: KnownAgent) -> Bool { agent.links.contains { hasApp($0.probe) } }

    /// Seen on this Mac: its folder is there, or its app answers.
    public func found(_ agent: KnownAgent) -> Bool { exists(path(agent)) || installed(agent) }

    /// Found, or not known to be elsewhere: when the folders cannot be checked, an agent is never taken to run on
    /// another computer for that reason alone.
    public func isOnThisMac(_ agent: KnownAgent) -> Bool { found(agent) || !canSee() }

    /// The agents found on this Mac, in their usual order.
    public func detected() -> [KnownAgent] { KnownAgent.allCases.filter(found) }

    /// Known agents that could not be looked for (the folders cannot be checked) and were not found another way.
    public func unchecked() -> [KnownAgent] { canSee() ? [] : KnownAgent.allCases.filter { !found($0) } }

    /// The real home folder; Launch Services for the links.
    public static var live: AgentDetection {
        let home = DefaultFolders.realHome()
        return AgentDetection(home: home, exists: { FileManager.default.fileExists(atPath: $0) },
                              hasApp: { NSWorkspace.shared.urlForApplication(toOpen: $0) != nil },
                              canSee: { FileManager.default.fileExists(atPath: home.path) })
    }
}

// MARK: - Stored choices

/// The agents added without any other record ("Claude Code · Connect" with no folder), and the records the owner said
/// belong to another row. Two settings; everything else is read from the records themselves.
public struct AgentRoster: Codable, Sendable, Hashable {
    public static let key = "agents.roster"

    public var added: [KnownAgent] = []
    /// "dispatch:<id>" or "personal:<id>" → the row key it belongs to.
    public var aliases: [String: String] = [:]

    public init(added: [KnownAgent] = [], aliases: [String: String] = [:]) { self.added = added; self.aliases = aliases }

    public static func load(from store: CounterphaseStore) -> AgentRoster {
        ((try? store.setting(key, as: AgentRoster.self)) ?? nil) ?? AgentRoster()
    }

    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    public mutating func add(_ agent: KnownAgent) {
        if !added.contains(agent) { added.append(agent) }
        added.sort { KnownAgent.allCases.firstIndex(of: $0)! < KnownAgent.allCases.firstIndex(of: $1)! }
    }

    public mutating func remove(_ agent: KnownAgent) { added.removeAll { $0 == agent } }
}

// MARK: - One row

/// What an agent can do, said plainly under its row, with one small action each.
public struct AgentCapability: Sendable, Hashable, Identifiable {
    public enum Kind: String, Sendable, Hashable { case requests, updates, activity }
    public enum State: Sendable, Hashable { case ready, available, problem }

    public var kind: Kind
    public var state: State
    /// "Ready to send requests", "Not set up yet".
    public var detail: String
    /// "Connect", "Set up", "Show activity…"; nil when there is nothing to do.
    public var action: String?
    public var help: String

    public var id: String { kind.rawValue }

    /// The old reading path, for an agent not set up to push.
    public static let fallbackLine = "Reads its folder every few minutes — set it up to push instead"
    public static let fallbackHelp = "Set up under \"It sends you updates\" and it tells Counterphase itself, so its folder is never read again."

    public var title: String {
        switch kind {
        case .requests: "You can send requests"
        case .updates: "It sends you updates"
        case .activity: "Activity"
        }
    }
}

public struct AgentConnection: Sendable, Hashable, Identifiable {
    /// The slug of its name: "claudecode", "hermes".
    public var key: String
    public var name: String
    public var known: KnownAgent?
    /// Added from "Add an agent…" or onboarding, with or without records.
    public var added = false
    public var dispatch: [DispatchConnection] = []
    /// Paired personal agents, revoked ones included (they can still be removed).
    public var personal: [PersonalAgent] = []
    /// The folder read for activity.
    public var activity: GrantedPath?
    /// The drop folder's row: any agent appending status lines.
    public var isDropFolder = false
    /// Its app answers the hand-over link.
    public var installed = false
    /// It pushes through counterphase-agent (allowed): its folders are not read.
    public var pushing = false
    /// It runs on another computer (AgentRemote): it sends updates by email and is never shown a Mac path.
    public var remote = false
    /// Set up to send updates by email.
    public var mail: AgentMailStatus?
    /// It asked to send updates and waits for Allow (`PushAgentsModel.askingRowKeys`).
    public var asking = false
    /// When the row was made, for "last update 12 min ago".
    public var asOf = Date.distantPast

    public var id: String { key }

    /// The id counterphase-agent uses for it ("claude-code"), when it can push.
    public var pushID: String? { known?.pushID }

    public var symbol: String { isDropFolder ? "tray.and.arrow.down" : known?.symbol ?? "point.3.connected.trianglepath.dotted" }

    public var activePersonal: [PersonalAgent] { personal.filter(\.active) }

    /// One line each: what the agent can do, and the action that sets it up.
    public var capabilities: [AgentCapability] {
        var out: [AgentCapability] = []
        if isDropFolder {
            out.append(AgentCapability(kind: .activity, state: .ready, detail: "Reads status lines from \(activity?.name ?? "the folder")",
                                       action: nil, help: "Any agent or hook can append one JSON line per update to a .jsonl file here."))
            return out
        }
        // Requests: Hand to agent for coding agents, the Runs API for Hermes and its kin.
        if let c = dispatch.first {
            let ok = c.lastTest?.capabilities.runs == true
            out.append(AgentCapability(kind: .requests, state: c.lastTest == nil ? .available : ok ? .ready : .problem,
                                       detail: c.lastTest == nil ? "Not checked yet" : ok ? "Ready to send requests" : "\(name) doesn't take requests at this address",
                                       action: "Check", help: "Sends to \(c.originLabel). Check asks it again with the saved key."))
        } else if mail?.trust == .sender {
            out.append(AgentCapability(kind: .requests, state: .ready, detail: "Hand to agent copies a request to paste", action: nil,
                                       help: "\(name) has no API: Hand to agent (⇧A) copies the item and your note, then opens it for you to paste."))
        } else if let target = known?.handoff {
            out.append(AgentCapability(kind: .requests, state: installed ? .ready : .problem,
                                       detail: installed ? "Hand to agent (⇧A) opens \(name)" : "\(name) isn't installed on this Mac",
                                       action: nil, help: target.help))
        } else {
            out.append(AgentCapability(kind: .requests, state: .available, detail: "Not connected yet", action: "Connect",
                                       help: "Its address and key. Counterphase sends to it; nothing listens on this Mac."))
        }
        // Updates: by email from another computer, pushed through counterphase-agent, or signed posts from a paired
        // agent's folder.
        if remote {
            out.append(emailCapability)
        } else if pushing {
            out.append(AgentCapability(kind: .updates, state: .ready, detail: "Pushes updates when it's ready", action: nil,
                                       help: "It runs counterphase-agent when it has something to say. Counterphase never reads its folders or pings it."))
        } else if asking {
            out.append(AgentCapability(kind: .updates, state: .available, detail: "Asked to send you updates", action: nil,
                                       help: "\(name) is set up and asks to send you updates. Nothing it sent shows until you allow it."))
        } else if let p = activePersonal.first {
            out.append(AgentCapability(kind: .updates, state: .ready, detail: p.kinds.map(\.title).joined(separator: ", "),
                                       action: nil, help: "Counterphase filters what it sends and never acts on it."))
        } else if pushID != nil {
            out.append(AgentCapability(kind: .updates, state: .available, detail: "Not set up yet", action: "Set up",
                                       help: "Gives \(name) one line to run. It then tells Counterphase when it's working, waiting or done; nothing listens on this Mac and no key is copied."))
        } else if known?.handoff == nil {
            out.append(AgentCapability(kind: .updates, state: .available, detail: personal.isEmpty ? "Not set up yet" : "Stopped",
                                       action: "Set up", help: "Gives the agent a key so Counterphase accepts its digests, alerts, results and questions."))
        }
        // Activity: the agent's own folder, read-only, only when asked for.
        if let watched = known?.watched {
            if pushing {
                if activity != nil {
                    out.append(AgentCapability(kind: .activity, state: .ready, detail: "Names and logs only: it pushes its state", action: nil,
                                               help: "Its folder is read on each refresh, never watched, for each session's name, question and latest log (for the one-line status). Stop under Edit forgets the folder."))
                }
            } else if activity != nil {
                out.append(AgentCapability(kind: .activity, state: .ready, detail: AgentCapability.fallbackLine, action: nil,
                                           help: watched.help + " " + AgentCapability.fallbackHelp))
            } else {
                out.append(AgentCapability(kind: .activity, state: .available, detail: "Off", action: "Show activity…", help: watched.help))
            }
        }
        return out
    }
}

// MARK: - Where the set-up stands

/// Where an agent's set-up stands, as the pill on its row says it (owner, 5 December 2026: nothing said set-up was
/// done or saved). Read from the saved records alone (the email pairing, whether it pushes, the last check of its
/// address, a request waiting for Allow), so it says the same when Settings opens again.
public enum AgentSetupState: Sendable, Hashable {
    case connected
    /// Its address is being asked now. Never saved: Settings shows it while a check runs.
    case checking
    case waitingForFirstEmail
    case waitingForKey
    /// It asked to send updates: Allow is on its row.
    case waitingForYou
    case needsAttention(String)

    public enum Tone: Sendable, Hashable { case good, waiting, problem }

    public var title: String {
        switch self {
        case .connected: "Connected"
        case .checking: "Checking…"
        case .waitingForFirstEmail: "Waiting for first email"
        case .waitingForKey: "Waiting for its key"
        case .waitingForYou: "Waiting for you"
        case .needsAttention: "Needs attention"
        }
    }

    /// Green, amber or red.
    public var tone: Tone {
        switch self {
        case .connected: .good
        case .checking, .waitingForFirstEmail, .waitingForKey, .waitingForYou: .waiting
        case .needsAttention: .problem
        }
    }

    /// Saved, and now the agent's turn: Copy request sits on its row.
    public var awaitsAgent: Bool { self == .waitingForFirstEmail || self == .waitingForKey }

    /// The hover on the pill.
    public func help(name: String) -> String {
        switch self {
        case .connected: "\(name) is set up. The lines below say what it can do."
        case .checking: "Asking \(name) whether it answers at its address."
        case .waitingForFirstEmail: "Saved. Nothing shows until its first email arrives and you allow it."
        case .waitingForKey: "Saved. Nothing shows until \(name) replies with its key, its first email arrives and you allow it."
        case .waitingForYou: "\(name) asks to send you updates. Nothing it sent shows until you allow it."
        case .needsAttention(let why): why
        }
    }
}

extension AgentConnection {
    /// The pill on the row. A request waiting for Allow comes first; then anything broken; then what is still awaited.
    public var setupState: AgentSetupState {
        if asking { return .waitingForYou }
        if isDropFolder { return .connected }
        if let c = dispatch.first {
            guard let test = c.lastTest else { return .needsAttention("\(name) hasn't answered at its address yet. Check asks it again.") }
            if !test.capabilities.runs { return .needsAttention("\(name) answered, but doesn't take requests at this address.") }
        }
        if let m = mail {
            if m.trust == .signed && m.fingerprint == nil { return .waitingForKey }
            return m.last == nil ? .waitingForFirstEmail : .connected
        }
        if !dispatch.isEmpty || pushing || activity != nil || !activePersonal.isEmpty { return .connected }
        if known?.handoff != nil {
            return installed ? .connected : .needsAttention("\(name) isn't installed on this Mac, so Hand to agent can't open it.")
        }
        if !personal.isEmpty { return .needsAttention("\(name)'s updates are stopped. Set up gives it a new key.") }
        return .needsAttention("\(name) isn't set up yet. Connect it, or set up its updates.")
    }

    /// "It sends you updates" for an agent on another computer: by email, never a Mac command.
    var emailCapability: AgentCapability {
        guard let m = mail else {
            return AgentCapability(kind: .updates, state: .available, detail: "Not set up yet", action: "Set up",
                                   help: "\(name) emails you its updates, signed with its own key; Counterphase keeps only the public half. Counterphase files them here and archives the emails; nothing listens on this Mac.")
        }
        var help: String
        if m.trust == .signed && m.fingerprint == nil {
            help = "Asked \(Self.ago(m.requested, now: asOf)) for its public key. Check reads its reply, or paste the key it gave you."
        } else if m.last == nil {
            help = "Asked \(Self.ago(m.requested, now: asOf)). Its first email to \(m.address) completes the set-up."
        } else {
            help = "It emails \(m.address) with subjects starting [Counterphase]. Counterphase files each update here and keeps the email in the \(AgentMailbox.name) folder."
        }
        if let sent = m.setupMailed { help = "Counterphase emailed \(name) its set-up \(Self.ago(sent, now: asOf)). " + help }
        if let fp = m.fingerprint { help += " Key fingerprint \(fp)." }
        if !m.senders.isEmpty, m.trust == .signed { help += " Sends from \(m.senders.joined(separator: ", "))." }
        if m.trust == .sender {
            help = AgentMailNotice.trustNote + " (\(m.senders.joined(separator: ", ")), checked by your mail provider). Its updates are notices only. " + help
        }
        if let w = m.warning { help = w.help + " " + help }
        if let note = m.note { help = note + " " + help }
        var detail: String
        if m.last == nil, let sent = m.setupMailed { detail = "Setup sent · " + Self.clock(sent) }
        else if m.trust == .signed && m.fingerprint == nil { detail = "By email · waiting for its key" }
        else if let w = m.warning { detail = "By email · " + w.line }
        else { detail = m.last.map { "By email · last update \(Self.ago($0, now: asOf))" } ?? "By email · waiting for its first update" }
        let updated = m.instructionsUpdated.map { asOf.timeIntervalSince($0) < 7 * 86_400 } ?? false
        if updated, m.last != nil || m.setupMailed == nil { detail += " · Sent updated instructions" }
        return AgentCapability(kind: .updates, state: m.last == nil ? .available : .ready, detail: detail, action: "Check", help: help)
    }

    /// "14:05": the time of day, 24-hour.
    static func clock(_ d: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "HH:mm"
        return f.string(from: d)
    }

    /// "just now", "12 min ago", "3 h ago", "2 days ago".
    public static func ago(_ d: Date, now: Date) -> String {
        let s = max(0, now.timeIntervalSince(d))
        if s < 60 { return "just now" }
        if s < 3600 { return "\(Int(s / 60)) min ago" }
        if s < 86_400 { return "\(Int(s / 3600)) h ago" }
        let days = Int(s / 86_400)
        return days == 1 ? "yesterday" : "\(days) days ago"
    }
}

/// An agent set up to send updates by email, as its row shows it.
public struct AgentMailStatus: Sendable, Hashable {
    public var agent: String
    public var address: String
    public var requested: Date
    public var last: Date?
    public var problem: String?
    public var trust: EmailPairing.Trust
    /// The addresses it sends from: confirmed by the owner, or learned from its first signed update.
    public var senders: [String]
    /// The pinned key's fingerprint, grouped ("65b6 0673 d6ed 884b"); nil while a signed agent's key is awaited.
    public var fingerprint: String?
    /// The Send to agent request whose reply carries its key.
    public var setupSend: String?
    /// It shares its sending address with another agent, or sends from the owner's main address.
    public var warning: AgentMailSenders.Warning?
    /// The set-up was emailed to the agent itself, and when updated instructions followed a new version.
    public var setupMailed: Date?
    public var instructionsUpdated: Date?

    public init(_ p: EmailPairing, warning: AgentMailSenders.Warning? = nil) {
        agent = p.agent; address = p.address; requested = p.requested; last = p.lastUpdate; problem = p.problem; trust = p.trust
        senders = p.senders; fingerprint = p.fingerprint; setupSend = p.setupSend; self.warning = warning
        setupMailed = p.setupMailed; instructionsUpdated = p.instructionsUpdated
    }

    /// The quiet hover note about the last mail that could not be used; no alarm.
    public var note: String? {
        guard let problem else { return nil }
        return problem == "unsigned" ? "Got an unsigned update; ask it to sign." : "Got an update Counterphase couldn't use (\(problem)); ask it to check its set-up."
    }
}

public enum AgentConnections {
    /// "Claude Code", "claude-code" and "claude_code" are one agent.
    public static func key(_ name: String) -> String {
        String(name.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.map(Character.init))
    }

    public static let dropFolderKey = "~dropfolder"

    /// Every agent, one row each: the known agents first in their order, then the others by name.
    /// - Parameter pushing: row keys of agents that push (`PushAgentsModel.allowedRowKeys`).
    /// - Parameter asking: row keys of agents waiting for Allow (`PushAgentsModel.askingRowKeys`).
    /// - Parameter onThisMac: whether a known agent's folder or app is on this Mac (an agent without one is remote).
    /// - Parameter mail: agents set up to send updates by email.
    /// - Parameter mainAddresses: the owner's connected account addresses, for the shared-address warning.
    /// - Parameter linkedAddresses: agent id → addresses of accounts shared with it (no warning for those).
    public static func rows(roster: AgentRoster, dispatch: [DispatchConnection], personal: [PersonalAgent], sources: AgentSourceSettings,
                            pushing: Set<String> = [], asking: Set<String> = [], mail: [EmailPairing] = [],
                            mainAddresses: Set<String> = [], linkedAddresses: [String: Set<String>] = [:], now: Date = Date(),
                            onThisMac: (KnownAgent) -> Bool = { _ in true }, localNames: Set<String> = AgentRemote.localNames(),
                            installed: (KnownAgent) -> Bool) -> [AgentConnection] {
        var rows: [String: AgentConnection] = [:]
        func row(_ key: String, name: String) -> AgentConnection {
            rows[key] ?? AgentConnection(key: key, name: KnownAgent(key: key)?.title ?? name, known: KnownAgent(key: key))
        }
        for a in roster.added {
            var r = row(a.key, name: a.title)
            r.added = true
            rows[a.key] = r
        }
        for a in KnownAgent.allCases {
            guard let w = a.watched, let path = sources[w] else { continue }
            var r = row(a.key, name: a.title)
            r.activity = path
            rows[a.key] = r
        }
        for c in dispatch {
            let k = roster.aliases["dispatch:\(c.id)"] ?? key(c.name)
            var r = row(k, name: c.name)
            r.dispatch.append(c)
            rows[k] = r
        }
        for p in personal {
            let k = roster.aliases["personal:\(p.id)"] ?? key(p.name)
            var r = row(k, name: p.name)
            r.personal.append(p)
            rows[k] = r
        }
        let byAgent = Dictionary(mail.map { ($0.agent, $0) }, uniquingKeysWith: { a, _ in a })
        for p in mail {
            let k = KnownAgent.allCases.first(where: { $0.pushID == p.agent })?.key ?? key(p.name)
            var r = row(k, name: p.name)
            r.mail = AgentMailStatus(p, warning: AgentMailSenders.warning(for: p.agent, in: byAgent, main: mainAddresses,
                                                                                linked: linkedAddresses[p.agent] ?? []))
            rows[k] = r
        }
        for (k, r) in rows {
            if let known = r.known { rows[k]?.installed = installed(known) }
            if pushing.contains(k) { rows[k]?.pushing = true }
            if asking.contains(k) || (r.mail.map { asking.contains(key($0.agent)) } ?? false) { rows[k]?.asking = true }
            rows[k]?.asOf = now
            rows[k]?.remote = r.mail != nil
                || AgentRemote.isRemote(dispatch: r.dispatch, known: r.known, onThisMac: r.known.map(onThisMac) ?? false, localNames: localNames)
        }
        var out = rows.values.sorted { a, b in
            switch (a.known.flatMap { KnownAgent.allCases.firstIndex(of: $0) }, b.known.flatMap { KnownAgent.allCases.firstIndex(of: $0) }) {
            case let (x?, y?): x < y
            case (_?, nil): true
            case (nil, _?): false
            default: a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
            }
        }
        if let drop = sources.dropFolder {
            out.append(AgentConnection(key: dropFolderKey, name: "Drop folder", activity: drop, isDropFolder: true))
        }
        return out
    }

    /// Rows that may be one agent under two names: one only takes requests and the other only sends updates, and one
    /// name starts with the other ("Hermes" and "Hermes VM"). The second is offered "These are the same agent".
    public static func ambiguous(_ rows: [AgentConnection]) -> [(keep: AgentConnection, merge: AgentConnection)] {
        var out: [(AgentConnection, AgentConnection)] = []
        for a in rows where !a.isDropFolder {
            for b in rows where b.key != a.key && !b.isDropFolder && b.known == nil {
                let complementary = (!a.dispatch.isEmpty && a.personal.isEmpty && b.dispatch.isEmpty && !b.personal.isEmpty)
                    || (a.dispatch.isEmpty && !a.personal.isEmpty && !b.dispatch.isEmpty && b.personal.isEmpty)
                guard complementary, b.key.hasPrefix(a.key), b.key.count > a.key.count else { continue }
                out.append((a, b))
            }
        }
        return out
    }

    /// The agents in "Add an agent…": found on this Mac and not yet a row.
    public static func offered(detected: [KnownAgent], rows: [AgentConnection]) -> [KnownAgent] {
        let shown = Set(rows.map(\.key))
        return detected.filter { !shown.contains($0.key) }
    }

    /// Known agents this Mac could not be checked for, not yet listed: offered in "Add an agent…" with a plain
    /// "couldn't check". Hermes keeps its own "on another computer" option, so only the coding agents are offered.
    public static func offeredUnchecked(_ unchecked: [KnownAgent], rows: [AgentConnection]) -> [KnownAgent] {
        let shown = Set(rows.map(\.key))
        return unchecked.filter { $0.handoff != nil && !shown.contains($0.key) }
    }

    /// Anything connected: the Agents tab and the empty states depend on it.
    /// `pushing`: agents allowed to push (coding agents are never paired as personal agents); `assistants`: personal
    /// agents that email.
    public static func anyConnected(roster: AgentRoster, dispatch: [DispatchConnection], personal: [PersonalAgent],
                                    sources: AgentSourceSettings, pushing: Set<String> = [], assistants: Int = 0) -> Bool {
        !roster.added.isEmpty || !dispatch.isEmpty || personal.contains(where: \.active) || !sources.isEmpty || !pushing.isEmpty
            || assistants > 0
    }
}

// MARK: - Connect's words

/// What Connect says after saving and checking, matched to what actually happened.
public enum ConnectReport {
    public static let ready = "Ready to send requests"

    /// Nil when it is ready.
    public static func message(_ error: ConnectorError?, health: ConnectorHealth?, name: String, address: URL) -> String? {
        if let error { return message(error, name: name, address: address) }
        guard let health else { return "The check could not finish. Try again." }
        return health.capabilities.runs ? nil : "\(name) answered, but doesn't take requests at this address."
    }

    static func message(_ e: ConnectorError, name: String, address: URL) -> String {
        switch e {
        case .unauthorized: return "\(name) needs a different key"
        case .missingToken: return "Enter \(name)'s key."
        case .insecureEndpoint: return "Use https, or http only for an address on this Mac."
        case .notFound: return "Something answered, but not \(name)'s API. Check the address and port."
        case .rateLimited, .unavailable: return "\(name) is busy or still starting. Try again in a moment."
        case .redirectRefused: return "This address sends Counterphase somewhere else. Use the address \(name) itself gives."
        case .unreadable: return "Something answered, but not like \(name) does. Check the address."
        case .http(let status, _): return "\(name) answered with an error (\(status))."
        case .sessionRefused, .idempotencyConflict, .unsupported: return e.message
        case .transport(let code, _): return unreachable(URLError.Code(rawValue: code), name: name, address: address)
        }
    }

    static func unreachable(_ code: URLError.Code, name: String, address: URL) -> String {
        let host = address.host(percentEncoded: false)?.lowercased() ?? ""
        switch code {
        case .notConnectedToInternet: return "This Mac is offline. Connect to the internet and try again."
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
             .serverCertificateHasUnknownRoot, .clientCertificateRejected:
            return "The address's certificate wasn't accepted. Use the https address Tailscale gives you."
        default: break
        }
        if isLocal(host) { return "Nothing answered on this Mac. Check that \(name) is running." }
        if isTailnet(host) { return "Can't reach this address. Check your Tailscale connection." }
        if code == .cannotFindHost || code == .dnsLookupFailed { return "Can't find this address. Check it for typos." }
        return "Can't reach this address. Check that \(name) is running and the address is right."
    }

    static func isLocal(_ host: String) -> Bool { host == "localhost" || host == "127.0.0.1" || host == "::1" || host.hasSuffix(".local") }

    /// A MagicDNS name or an address in Tailscale's 100.64.0.0/10.
    static func isTailnet(_ host: String) -> Bool {
        if host.hasSuffix(".ts.net") { return true }
        let parts = host.split(separator: ".").compactMap { Int($0) }
        return parts.count == 4 && parts[0] == 100 && (64...127).contains(parts[1])
    }
}
