// Push-first agents on the main actor: the requests to allow, the agents that push, and the owner's answers
// (PushInbox.swift has the work). "Allow Claude Code to send you updates?" shows in the Brief's agents section, the
// Agents tab and Settings → Agents, with Allow and Not now. No key is ever shown or copied.

import SwiftUI
import Observation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseModels

/// Why setting an agent up failed, in plain sentences for the row's note. A Swift error's printed form
/// (`Error Domain=NSCocoaErrorDomain Code=513 …`) never reaches the screen.
enum AgentSetupFailure {
    /// Setting up updates by email.
    static func pairing(_ error: any Error, name: String) -> String {
        if (error as? AgentEnvelopeError)?.reason.contains("which address") == true {
            return "Couldn't set up \(name). Say which address it writes from."
        }
        return "Couldn't set up \(name). It could not be saved on this Mac. Try again."
    }

    /// "Set up for me": writing the agent's hooks or skill into the folder the owner chose.
    static func install(_ error: any Error, name: String, folder: String) -> String {
        if let e = error as? AgentEnvelopeError {
            if e.reason.contains("not a JSON object") {
                return "\(name)'s settings file is not valid JSON, so Counterphase left it alone. Fix the file, then set up again."
            }
            if e.reason.hasPrefix("could not write") { return notAllowed(name: name, folder: folder) }
        }
        if ModelDownloadError.isOutOfSpace(error) {
            return "This Mac is out of space, so \(name) could not be set up. Free some space, then set up again."
        }
        if refused(error) { return notAllowed(name: name, folder: folder) }
        return "Counterphase couldn't set up \(name) in \(folder). Nothing else was changed. Try again."
    }

    private static func notAllowed(name: String, folder: String) -> String {
        "Counterphase isn't allowed to write in \(folder). Choose \(name)'s own folder when asked, then set up again."
    }

    /// The system refused the write (permissions, the sandbox, a read-only volume), anywhere in the error's chain.
    static func refused(_ error: any Error) -> Bool {
        var next: NSError? = error as NSError
        for _ in 0..<5 {
            guard let e = next else { return false }
            if e.domain == NSCocoaErrorDomain,
               [NSFileWriteNoPermissionError, NSFileReadNoPermissionError, NSFileWriteVolumeReadOnlyError].contains(e.code) { return true }
            if e.domain == NSPOSIXErrorDomain, [Int(EACCES), Int(EPERM), Int(EROFS)].contains(e.code) { return true }
            next = e.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }
}

@MainActor @Observable
public final class PushAgentsModel {
    public private(set) var registry = PushRegistry()
    /// Agents set up to send updates by email (AgentMailUpdates.swift).
    public private(set) var email = EmailPairingBook()
    public private(set) var lastReport: PushDrainReport?
    public var notice: String?
    @ObservationIgnored public var engine: PushInboxEngine?
    /// Requests whose short line the on-Mac model is writing now ("agent:request id"): their cards show the dots.
    public var writingLines: Set<String> = []
    /// After a pass or an answer that changed something: the runtime shows the new rows and posts, asks the model
    /// for Brief lines, and stops reading the folders of agents that now push.
    @ObservationIgnored public var changed: (@MainActor (PushDrainReport, _ agentsChanged: Bool) async -> Void)?
    @ObservationIgnored private var draining = false
    @ObservationIgnored private var again = false

    public init(engine: PushInboxEngine? = nil) {
        self.engine = engine
        if let engine { reloadState(engine) }
    }

    /// Reads the registry and the email book again (tests, after the engine changed them directly).
    func reloadStored() { if let engine { reloadState(engine) } }

    private func reloadState(_ engine: PushInboxEngine) {
        registry = PushRegistry.load(from: engine.store)
        let book = EmailPairingBook.load(from: engine.store)
        if book != email { email = book }
    }

    public var requests: [PushAgentRecord] { registry.pending }
    public var allowed: Set<String> { registry.allowed }

    public func record(_ id: String) -> PushAgentRecord? { registry.agents[id] }

    /// The row key (Settings → Agents) of an agent id: "claude-code" → "claudecode".
    public static func rowKey(_ id: String) -> String { AgentConnections.key(id) }

    /// Allowed agents by row key, for Settings' rows.
    public var allowedRowKeys: Set<String> { Set(registry.agents.values.filter { $0.state == .allowed }.flatMap { [Self.rowKey($0.id), Self.rowKey($0.name)] }) }

    /// Agents waiting for Allow by row key, for the "Waiting for you" pill on Settings' rows.
    public var askingRowKeys: Set<String> { Set(registry.pending.flatMap { [Self.rowKey($0.id), Self.rowKey($0.name)] }) }

    /// One pass over the inbox. A pass asked for while one runs becomes one more.
    public func drain() async {
        guard let engine else { return }
        if draining { again = true; return }
        draining = true
        defer { draining = false }
        var passes = 0
        repeat {
            again = false
            passes += 1
            let before = registry.allowed
            let report = await Task.detached(priority: .userInitiated) { engine.drain() }.value
            reloadState(engine)
            lastReport = report
            if report.changedAnything || report.rejected > 0 { await changed?(report, registry.allowed != before || !report.asking.isEmpty) }
            if report.more && passes < 20 { again = true }      // a full inbox drains in bounded passes
        } while again
    }

    /// Allow: the agent's token is minted and left for its helper; what it held is imported at once.
    public func allow(_ id: String) async {
        guard let engine else { return }
        let name = registry.agents[id]?.name ?? id
        let reviewed = registry.agents[id]?.request          // the request the owner was shown
        let report = await Task.detached { engine.allow(id, reviewed: reviewed) }.value
        reloadState(engine)
        notice = report.failure ?? "\(name) can send you updates."
        await changed?(report, true)
    }

    public func notNow(_ id: String) {
        guard let engine else { return }
        let name = registry.agents[id]?.name ?? id
        engine.decline(id)
        reloadState(engine)
        notice = "\(name) won't send you updates. Set it up again in Settings → Agents to change that."
        Task { await changed?(PushDrainReport(), true) }
    }

    /// Disconnect from Settings: the token goes, its rows go, its folders may be read again if granted.
    public func disconnect(_ id: String) {
        guard let engine else { return }
        notice = engine.disconnect(id)
        reloadState(engine)
        Task { await changed?(PushDrainReport(), true) }
    }

    /// "Set up" again after Not now or Disconnect: its next hello asks once more.
    public func setUpAgain(_ id: String) {
        guard let engine else { return }
        engine.forget(id)
        reloadState(engine)
    }

    // MARK: By email

    /// Mail ids already read in full that were not a usable update: not read again until a pairing changes.
    @ObservationIgnored private var mailLooked: Set<Int64> = []
    @ObservationIgnored private var receiving = false
    /// A pass was asked for while one ran: its mail is read straight after, not on the next sync (7 December 2026).
    @ObservationIgnored private var missedPass = false
    /// Reads mail again (the runtime's rebuild); called when a pass was missed.
    @ObservationIgnored public var rerun: (@MainActor () -> Void)?

    /// Mail filed away as agent updates: never listed, counted or shown in the Brief.
    public var filedMail: Set<Int64> { email.filedIDs }

    /// Any agent set up to email, or mail still filed: the intake has something to do.
    public var readsMail: Bool { !email.pairings.isEmpty || !email.filed.isEmpty }

    /// Synced inbox mail worth reading in full: "[Counterphase] …" subjects only, so an agent's (or the owner's own)
    /// other mail is never read here. Mail already filed is not read again (it stays hidden and is archived until it
    /// leaves the inbox).
    public func mailToRead(_ items: [MailItem]) -> [MailItem] {
        guard !email.pairings.isEmpty else { return [] }
        let filed = filedMail
        return items.filter { m in
            m.inbox && !filed.contains(m.id) && !mailLooked.contains(m.id) && AgentMailTransport.isUpdateSubject(m.subject)
        }
    }

    /// When each filed mail was last sent to Archive: a failed archive (offline) is tried again after this long.
    @ObservationIgnored private var archiveTried: [Int64: Date] = [:]
    public static let archiveRetry: TimeInterval = 10 * 60

    /// Filed mail still in the inbox whose archive is due now; marks them tried.
    public func dueForArchive(_ ids: [Int64], now: Date) -> [Int64] {
        let filed = filedMail
        archiveTried = archiveTried.filter { filed.contains($0.key) }
        let due = ids.filter { filed.contains($0) && archiveTried[$0].map { now.timeIntervalSince($0) >= Self.archiveRetry } ?? true }
        for id in due { archiveTried[id] = now }
        return due
    }

    /// One pass over mail read in full. Mail whose body is not synced yet is left out, so it is read next time.
    public func receive(_ ready: [AgentMail]) async -> AgentMailReport? {
        guard let engine, readsMail, !ready.isEmpty else { return nil }
        guard !receiving else { missedPass = true; return nil }
        receiving = true
        defer {
            receiving = false
            if missedPass { missedPass = false; rerun?() }
        }
        let pairingsBefore = email.pairings.keys.sorted()
        let report = await Task.detached(priority: .userInitiated) { engine.receive(mail: ready) }.value
        reloadState(engine)
        let filed = Set(report.filed)
        if report.drain.failure == nil {
            for m in ready where !filed.contains(m.id) { mailLooked.insert(m.id) }
        }
        if email.pairings.keys.sorted() != pairingsBefore { mailLooked = [] }
        if report.drain.changedAnything || report.drain.rejected > 0 || !report.drain.asking.isEmpty {
            await changed?(report.drain, !report.drain.asking.isEmpty)
        }
        return report
    }

    /// Starts a signed email pairing: nothing secret is made; the agent's public key is pinned later. False, with a
    /// notice, when the store refused.
    public func pairEmail(agent: String, name: String, address: String, account: String?, via: EmailPairing.Via,
                          from sender: String? = nil) -> Bool {
        guard let engine else { return false }
        do {
            let from = sender.map(MailAssistants.address).flatMap { $0.contains("@") ? $0 : nil }
            try engine.pairEmail(agent: agent, name: name, address: address, account: account, via: via, senders: from.map { [$0] } ?? [])
            reloadState(engine)
            mailLooked = []
            return true
        } catch {
            notice = AgentSetupFailure.pairing(error, name: name)
            return false
        }
    }

    /// An agent that cannot keep a key (a ChatGPT dot): trusted by the address it writes from. True when saved.
    public func pairSender(agent: String, name: String, address: String, account: String?, sender: String) -> Bool {
        guard let engine else { return false }
        do {
            // A blank address is no address: the engine then says which one is missing.
            let from = sender.trimmingCharacters(in: .whitespaces).lowercased()
            try engine.pairEmail(agent: agent, name: name, address: address, account: account, via: .copied, trust: .sender,
                                 senders: from.isEmpty ? [] : [from])
            reloadState(engine)
            mailLooked = []
            return true
        } catch {
            notice = AgentSetupFailure.pairing(error, name: name)
            return false
        }
    }

    /// The set-up was emailed to the agent (or updated instructions followed a new version).
    public func noteSetupMailed(_ agent: String, revision: Int, messageID: String?, update: Bool) {
        guard let engine else { return }
        engine.noteSetupMailed(agent, revision: revision, messageID: messageID, update: update)
        reloadState(engine)
    }

    public func noteSetupSend(_ agent: String, send: String) {
        guard let engine else { return }
        engine.noteSetupSend(agent, send: send)
        reloadState(engine)
    }

    /// Pins the public key found in the agent's reply (or pasted by the owner). Returns the fingerprint, or why not.
    public func pinKey(_ agent: String, from text: String) -> Result<String, AgentEnvelopeError> {
        guard let engine else { return .failure(.init("pushing is not available")) }
        guard let found = AgentMailTransport.publicKey(fromReply: text) else { return .failure(.init("no Ed25519 public key in it")) }
        guard AgentMailTransport.fingerprintAgrees(found.fingerprint, key: found.key) else {
            return .failure(.init("the fingerprint it gave doesn't match its key"))
        }
        do {
            let fp = try engine.pinKey(agent, publicKey: found.key)
            reloadState(engine)
            mailLooked = []
            return .success(fp)
        } catch let e as AgentEnvelopeError {
            return .failure(e)
        } catch {
            return .failure(.init("its key couldn't be saved"))
        }
    }

    /// The request did not go out: the pairing is undone.
    public func cancelEmail(_ agent: String) {
        guard let engine else { return }
        engine.cancelEmail(agent)
        reloadState(engine)
    }

    /// The pairing of an agent id or row key.
    public func emailPairing(rowKey: String) -> EmailPairing? {
        email.pairings.values.first { Self.rowKey($0.agent) == rowKey || Self.rowKey($0.name) == rowKey }
    }

    // MARK: Setting up

    /// The id the helper uses for a known agent.
    public static func agentID(_ known: KnownAgent) -> String? { known.pushID }

    /// The one line the owner gives the agent. The agent runs it; Counterphase then asks to allow it.
    public static func setupRequest(agentID: String, home: AgentHome) -> String {
        let helper = "~/" + AgentHome.folder + "/bin/" + AgentCLI.name
        return "Please run `\(helper) install \(agentID)` so you can send me updates in Counterphase, then tell me what it printed."
    }

    /// "Set up for me": Counterphase writes the agent's hooks or skill itself, into the folder the owner just granted.
    public func setUpForMe(_ known: KnownAgent, folder: URL) -> String {
        guard let engine, let id = Self.agentID(known) else { return "Counterphase can't set up \(known.title) itself." }
        engine.forget(id)
        let ok = folder.startAccessingSecurityScopedResource()
        defer { if ok { folder.stopAccessingSecurityScopedResource() } }
        do {
            let r = try AgentInstaller(home: engine.home, agentFolder: folder).install(agent: id, name: known.title, now: engine.now())
            reloadState(engine)
            Task { await drain() }
            return r.helloSent ? "Set up. Allow \(known.title) when it asks." : "\(known.title) is set up and allowed."
        } catch {
            return AgentSetupFailure.install(error, name: known.title, folder: folder.lastPathComponent)
        }
    }

    /// Pushed rows to show (status book), read off the main actor.
    public func statuses() async -> [AgentStatus] {
        guard let engine else { return [] }
        let store = engine.store
        return await Task.detached { PushStatusBook.load(from: store).statuses(lines: PushJudgements.load(from: store).byPost) }.value
    }
}

extension KnownAgent {
    /// The id counterphase-agent uses for it; nil for T3 Code, which has no hooks of its own (the agents it runs do).
    public var pushID: String? {
        switch self {
        case .claudeCode: AgentProfile.claudeCode.rawValue
        case .codex: AgentProfile.codex.rawValue
        case .hermes: AgentProfile.hermes.rawValue
        case .antigravity: AgentProfile.antigravity.rawValue
        case .t3Code: nil
        }
    }
}

// MARK: - Views

/// "Allow Claude Code to send you updates?" with Allow and Not now, one card per agent asking.
struct PushRequestCards: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: PushAgentsModel

    var body: some View {
        VStack(spacing: 6) {
            ForEach(model.requests) { r in
                HStack(spacing: 10) {
                    Image(systemName: "hand.raised").foregroundStyle(p.agents)
                    Text("Allow \(r.name) to send you updates?").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                        .lineLimit(1)
                    if r.held > 0 {
                        Text("\(r.held) waiting").font(.system(size: 12.5)).foregroundStyle(p.faint).fixedSize()
                    }
                    Spacer(minLength: 8)
                    QuietButton(title: "Not now") { model.notNow(r.id) }
                    PillButton("Allow", primary: p.agents, compact: true) { Task { await model.allow(r.id) } }
                }
                .padding(.horizontal, 12).padding(.vertical, 9)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.agents.opacity(0.08)))
                .apHelp(model.email.pairings[r.id] != nil
                        ? "\(r.name) emailed a signed update. Nothing it sent is shown until you allow it. Not now deletes what it sent and forgets its key."
                        : "\(r.name) (\(r.id)) asked through counterphase-agent. Nothing it sent is shown until you allow it. Allow gives it a private token; Not now deletes what it sent.")
            }
        }
    }
}
