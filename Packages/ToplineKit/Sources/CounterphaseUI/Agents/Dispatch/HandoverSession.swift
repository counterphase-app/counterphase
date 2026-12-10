// Hand to agent, inline (docs/proposals/2026-12-06-hand-to-agent-inline.md). One composer is open in the whole app, in
// the slot of the item it is about; `HandoverSession` is that composer's state: the item, the agent, the request, the
// parts that go and the packet they make, fitted to what the agent takes (Knowledge/HandoverLimits.swift). Nothing here
// sends: `AgentSendModel.send()` does, through the one delivery path the Agents page's bar also uses.

import Foundation
import CounterphaseCore
import Observation
import CounterphaseDispatch
import CounterphaseStore

/// Where a composer sits. An item's slot is its item key; a request without an item has a named slot.
public enum HandoverSlotKey {
    /// The Brief's "Ask an agent" line.
    public static let brief = "prompt:brief"

    public static func isPrompt(_ key: String) -> Bool { key.hasPrefix("prompt:") }
}

/// What a coding hand-over did, shown in the item's slot until the reader moves on.
public struct HandoverSlotReceipt: Sendable, Hashable {
    public var target: HandoverTarget
    public var receipt: HandoverReceipt
    public var at: Date
    /// The request, kept so Reconnect folder… can hand over again.
    public var prompt: String
    /// The exact payload that was previewed and sent (switches, fence and all), so Reconnect folder… hands over the
    /// same bytes rather than rebuilding them with default switches and a new fence.
    public var payload: HandoverPayload?
    public var includes: HandoverIncludes?

    public init(target: HandoverTarget, receipt: HandoverReceipt, at: Date, prompt: String,
                payload: HandoverPayload? = nil, includes: HandoverIncludes? = nil) {
        self.target = target; self.receipt = receipt; self.at = at; self.prompt = prompt
        self.payload = payload; self.includes = includes
    }
}

/// A hand-over to an email agent, followed in its slot: the outbox row, and what Undo puts back in the composer.
public struct HandoverSlotEmailSend: Sendable, Hashable {
    /// The outbox row (`AgentEmailSend.id`).
    public var id: String
    /// The request as the owner wrote it, without the attachment note.
    public var prompt: String
    public var includes: HandoverIncludes
    public var includeAttachments: Bool

    /// The trail's agent for a hand-over by email: "email:Muse" (`KnowledgeCenter.agentName` shows "Muse").
    public static let trailPrefix = "email:"

    public init(id: String, prompt: String, includes: HandoverIncludes, includeAttachments: Bool) {
        self.id = id; self.prompt = prompt; self.includes = includes; self.includeAttachments = includeAttachments
    }
}

/// What an item's slot shows. One thing at a time.
public enum HandoverSlotState: Sendable, Hashable {
    case idle
    case composing
    /// Send was pressed and the outbox row or the file is being written.
    case sending(agent: String)
    /// A personal agent's request: sending, working, answered, or not delivered.
    case request(AgentRequestCue)
    /// A coding hand-over's receipt.
    case receipt(HandoverSlotReceipt)
    /// A hand-over to an email agent: in its undo pause, sending, sent, or not sent.
    case email(AgentEmailSend)

    /// Pure: the composer wins, then a send in flight, then whichever of the receipt, the request and the email is newest.
    public static func resolve(composing: Bool, sending: String?, receipt: HandoverSlotReceipt?, cue: AgentRequestCue?,
                               email: AgentEmailSend? = nil) -> HandoverSlotState {
        if composing { return .composing }
        if let sending { return .sending(agent: sending) }
        var candidates: [(Date, HandoverSlotState)] = []
        if let receipt { candidates.append((receipt.at, .receipt(receipt))) }
        if let cue { candidates.append((cue.sent, .request(cue))) }
        if let email { candidates.append((email.at, .email(email))) }
        // Ties keep the older order: a receipt over a request, both over an email.
        return candidates.enumerated().max { a, b in a.element.0 != b.element.0 ? a.element.0 < b.element.0 : a.offset > b.offset }?
            .element.1 ?? .idle
    }
}

@MainActor @Observable
public final class HandoverSession: Identifiable {
    /// The slot this composer sits in: the item's key, or a prompt slot.
    public let slot: String
    public var item: HandoverItem? {
        didSet {
            guard item != oldValue else { return }
            invalidate()
            safety = nil
            awaitingConfirm = false
            assessSafety()
            if item?.subject.key != oldValue?.subject.key { attachments = []; includeAttachments = false; loadAttachments() }
        }
    }
    /// The mail's own files (images, PDFs, documents) that can go with it, read when the composer opens.
    public internal(set) var attachments: [AgentAttachment] = []
    /// The owner chose to send them (off by default: an explicit opt-in).
    public var includeAttachments = false { didSet { if includeAttachments != oldValue { invalidate() } } }
    /// The folder the files are staged in for this composer, fixed so the preview names the exact paths.
    public let attachmentBatch = UUID()
    public var target: SendTarget {
        didSet {
            guard target != oldValue else { return }
            // A confirm was for the agent it named; another agent asks again.
            awaitingConfirm = false
            mode = model?.mode(for: target) ?? .default
            invalidate()
            model?.remember(target, kind: item?.subject.kind)
            refreshFirstUse()
        }
    }
    public var prompt: String
    public var includes: HandoverIncludes { didSet { if includes != oldValue { invalidate() } } }
    /// Per-agent execution mode for this hand-over (propose-only by default).
    public var mode: HandoverMode {
        didSet {
            guard mode != oldValue else { return }
            model?.setMode(mode, for: target)
            invalidate()
        }
    }
    /// Nonce fence fixed for this composer session so preview and delivered bytes always match verbatim.
    public let fence = UntrustedFence.handover()
    /// The local injection check of the item (HandoverGate), read off the main thread when the item arrives; nil
    /// until then, and for a request without an item.
    public private(set) var safety: HandoverSafetyDecision?
    /// A Send was held back because the item is flagged: the drawer shows what goes and Send reads "Send anyway".
    public internal(set) var awaitingConfirm = false
    /// "What goes" is open under the line.
    public var drawerOpen = false
    /// This address has not been sent to before: the drawer is open and Send names the agent.
    public private(set) var firstUse = false
    /// Why the last Send did not go, kept in the composer with the request.
    public var problem: String?
    /// "Follow up on ‘Two dates to act on’" while a follow-up is written.
    public var placeholderOverride: String?
    /// Bumped when the composer is asked for again, so its field takes focus.
    public private(set) var focusRequest = 0
    /// The suggested requests, chosen when the composer opened; they never reorder after they are drawn.
    public internal(set) var suggestions: [HandoverSuggestion] = []

    @ObservationIgnored weak var model: AgentSendModel?
    @ObservationIgnored private var fitCache: (reserve: Int, fit: HandoverFit)?
    @ObservationIgnored private var sizeCache: HandoverSizes?
    @ObservationIgnored public private(set) var fitBuildCount = 0
    /// The packet's timestamp, fixed while the composer is open so the size does not shift between renders.
    @ObservationIgnored let opened: Date
    /// Bumped when the parts change; views read it so the cached sizes are recomputed lazily.
    private var partsVersion = 0

    init(slot: String, item: HandoverItem?, target: SendTarget, prompt: String = "", model: AgentSendModel) {
        self.slot = slot; self.item = item; self.target = target; self.prompt = prompt; self.model = model
        self.mode = model.mode(for: target)
        includes = .defaults(for: item?.subject.kind ?? .mail)
        opened = model.now()
        refreshFirstUse()
        assessSafety()
        loadAttachments()
    }

    /// Reads the mail's files from the stored message.
    func loadAttachments() {
        guard let item, item.subject.kind == .mail, let services = model?.knowledge?.services else { return }
        let subject = item.subject
        Task { [weak self] in
            let files = await services.attachments(for: subject)
            guard let self, self.item?.subject.key == subject.key else { return }
            self.attachments = files
        }
    }

    /// The files go with this hand-over: chosen, and the agent takes files (an email agent as real attachments, a
    /// coding agent on this Mac as staged copies). A Runs API agent never gets them.
    public var attachmentsGo: Bool {
        includeAttachments && !attachments.isEmpty && AgentAttachmentSupport.supports(target)
    }

    /// The files are staged on this Mac for a coding agent to read (an email agent gets them in the email instead).
    public var stagesAttachments: Bool {
        guard attachmentsGo, case .coding = target else { return false }
        return true
    }

    /// The lines naming the files, added under the request: their staged paths, or the names attached to the email.
    var attachmentNote: String {
        guard attachmentsGo else { return "" }
        if case .email = target { return AgentAttachmentStaging.emailNote(attachments, fromItem: true) }
        guard let staging = model?.staging else { return "" }
        return AgentAttachmentStaging.promptNote(staging.plan(attachments, batch: attachmentBatch), list: attachments, fromItem: true)
    }

    /// The request as it goes: the owner's words and, when files go, where they are.
    var request: String { AgentAttachmentStaging.prompt(prompt, with: attachmentNote) }

    /// Reads the item's injection check off the main thread; a result for an item since replaced is dropped.
    private func assessSafety() {
        guard let item else { return }
        Task { [weak self] in
            let a = await HandoverGate.assessAsync(item)
            guard let self, self.item == item, self.safety == nil else { return }
            self.safety = HandoverSafetyDecision(assessment: a)
        }
    }

    /// The check now, read on the spot when Send comes before the background read finished.
    func ensureSafety() -> HandoverSafetyDecision? {
        guard let item else { return nil }
        if let safety { return safety }
        let d = HandoverGate.decision(item)
        safety = d
        return d
    }

    /// The item is flagged: the composer shows the calm warning.
    public var flagged: Bool { item != nil && safety?.assessment.isFlagged == true }

    /// Sending now would be held back for an explicit confirm (flagged item, a one-click or folder target).
    func needsConfirm() -> Bool {
        guard let d = ensureSafety() else { return false }
        return !HandoverGate.allows(d, target: target)
    }

    public nonisolated var id: String { slot }

    func focus() { focusRequest += 1 }

    private func invalidate() {
        fitCache = nil
        sizeCache = nil
        partsVersion += 1
    }

    func refreshFirstUse() {
        let first = model?.isFirstUse(target) ?? false
        if first != firstUse { firstUse = first }
        // The first hand-over to an address shows the exact packet before Send (owner, 6 December 2026).
        if first, item != nil { drawerOpen = true }
    }

    // MARK: The agent

    public var targetLabel: String { model?.label(target) ?? target.id }

    /// A personal agent's request leaves this Mac; a coding hand-over stays on it.
    public var isPersonal: Bool { if case .agent = target { true } else { false } }

    /// An email agent: the hand-over goes as an email from the owner's account.
    public var isEmail: Bool { if case .email = target { true } else { false } }

    public var limits: HandoverLimits { .of(target) }

    // MARK: The packet

    private var promptBytes: Int {
        let p = request.trimmingCharacters(in: .whitespacesAndNewlines)
        return p.isEmpty ? 0 : p.utf8.count + 2
    }

    /// The item's packet without the request, fitted with room kept for the request. Refitted only when the parts
    /// change or the request grows past the room kept (never per keystroke).
    private func fitted() -> HandoverFit? {
        _ = partsVersion
        guard let item else { return nil }
        let need = promptBytes
        if let c = fitCache {
            // Nothing was left out and it still fits with the request: the cached packet stands.
            if !c.fit.trim.leftOut, c.fit.bytes + need <= c.fit.cap { return c.fit }
            if c.fit.trim.leftOut, need <= c.reserve, need > c.reserve - 4_096 || c.reserve == 0 { return c.fit }
        }
        func make(_ reserve: Int) -> HandoverFit {
            fitBuildCount += 1
            return HandoverBudget.fit(item, includes: includes, prompt: "", targetLabel: targetLabel, mode: mode,
                                      now: opened, limits: limits, reserve: reserve, fence: fence)
        }
        var fit = make(0)
        var reserve = 0
        if fit.trim.leftOut || fit.bytes + need > fit.cap {
            // Room for the request in 2 KB steps, so typing refits at most every 2,000 characters.
            reserve = ((need + 2_047) / 2_048) * 2_048
            fit = make(reserve)
        }
        fitCache = (reserve, fit)
        return fit
    }

    public var fit: HandoverFit? { fitted() }

    /// Exactly what goes when an item is attached: assembled in O(1) from the cached suffix so keystrokes never
    /// rebuild the packet, and identical byte-for-byte to `payload.packet`.
    public var packet: String? {
        guard let fit = fitted() else { return nil }
        return HandoverPacket.assemble(prompt: request, suffix: fit.suffix)
    }

    /// The single destination payload built once and shared verbatim between preview and delivery.
    public var payload: HandoverPayload {
        let text = request.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let f = fitted() else {
            return HandoverPayload(prompt: text, packet: nil, fit: nil, mode: mode, fence: fence, created: opened)
        }
        let full = HandoverPacket.assemble(prompt: text, suffix: f.suffix)
        let exactFit = HandoverFit(packet: full, suffix: f.suffix, fence: fence, bytes: full.utf8.count,
                                   fullBytes: f.fullBytes + promptBytes, trim: f.trim, cap: f.cap, fits: full.utf8.count <= f.cap)
        return HandoverPayload(prompt: text, packet: full, fit: exactFit, mode: mode, fence: fence, created: opened)
    }

    /// Earlier thread messages that will actually leave in this packet (respecting the switch and trimming), oldest first.
    public var includedThreadTurns: [HandoverThreadTurn] {
        guard let item, includes.thread else { return [] }
        let turns = item.thread.sorted { $0.date < $1.date }.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let dropped = min(max(fitted()?.trim.threadDropped ?? 0, 0), turns.count)
        return Array(turns.dropFirst(dropped))
    }

    /// The packet's size with the request as typed, added arithmetically.
    public var bytes: Int { (fitted()?.bytes ?? 0) + promptBytes }

    /// The request, the rules and the item's details alone are more than an inline send takes.
    public var overCap: Bool {
        guard limits.refusesOver, let fit = fitted() else { return false }
        return fit.bytes + promptBytes > fit.cap
    }

    /// Bytes each part adds, for the drawer's switches and the "leave out" chips. Measured when first read after a change.
    public var sizes: HandoverSizes {
        _ = partsVersion
        if let sizeCache { return sizeCache }
        guard let item else { return HandoverSizes() }
        let s = HandoverBudget.sizes(item, includes: includes, targetLabel: targetLabel, mode: mode, now: opened, fence: fence)
        sizeCache = s
        return s
    }

    /// The parts this item has, as the drawer lists them (switched off ones stay listed, so they can come back).
    public var parts: [HandoverSizes.Part] {
        guard let item else { return [] }
        var out: [HandoverSizes.Part] = [.metadata]
        let d = item.summary
        if (d.map { !$0.isEmpty && !$0.refused } ?? false) || !item.subject.gist.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { out.append(.summary) }
        if !item.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { out.append(.note) }
        if item.highlights.contains(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) { out.append(.highlights) }
        if !(item.selection ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { out.append(.selection) }
        if !(item.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { out.append(.body) }
        if !item.thread.isEmpty { out.append(.thread) }
        return out
    }

    /// One tap each when something was left out: the parts still going, largest first, with what leaving them out saves.
    public var leaveOut: [(part: HandoverSizes.Part, saves: Int)] {
        guard let fit = fitted(), fit.trim.leftOut || overCap else { return [] }
        let s = sizes
        return s.present.filter { $0 != .metadata && includes[$0] }.map { ($0, s[$0]) }.sorted { $0.saves > $1.saves }
    }

    // MARK: Words

    public var placeholder: String {
        if let placeholderOverride, prompt.isEmpty { return placeholderOverride }
        return item == nil ? "What should \(targetLabel) do?" : "What should \(targetLabel) do with it?"
    }

    /// "the full mail with 3 earlier messages", "the article", "details and summary".
    public var whatGoes: String {
        guard let item else { return "your request" }
        let kind = item.subject.kind
        let hasBody = includes.body && parts.contains(.body)
        var s: String
        if hasBody {
            s = switch kind {
            case .mail: "full mail"
            case .feed: "full text"
            case .reminder: "the reminder and its notes"
            case .event: "the event"
            case .agent: "its recent output"
            }
        } else {
            s = switch kind {
            case .mail: "the mail's details"
            case .feed: "the article's details"
            case .reminder: "the reminder"
            case .event: "the event"
            case .agent: "its status"
            }
            if includes.summary, parts.contains(.summary), kind == .mail || kind == .feed { s += " and summary" }
        }
        let sent = includes.thread ? item.thread.count - (fitted()?.trim.threadDropped ?? 0) : 0
        if sent > 0 { s += " with \(sent) earlier \(sent == 1 ? "message" : "messages")" }
        if includes.selection, parts.contains(.selection) { s += ", your selection first" }
        return s
    }

    /// Where it goes, in a few words: "Goes to Hermes at hermes.example.net".
    public var destinationLine: String {
        switch target {
        case .agent(let id):
            guard let c = model?.connection(id) else { return "Connect this agent in Settings → Agents" }
            return "Goes to \(c.name) at \(c.baseURL.host() ?? c.originLabel)"
        case .coding(let t):
            if t == .t3Code, case .project(let name, _, _) = destination {
                // T3 Code's link reaches the project only by its GitHub repository (HandoverLinks).
                let opens = (item == nil ? "Opens " : "Saves a file in Hand-overs, then opens ")
                return destination?.t3Repository != nil
                    ? opens + "a new T3 Code chat in " + name + ". " + HandoverReceipt.nothingRuns
                    : opens + "a new T3 Code chat; choose " + name + " there. " + HandoverReceipt.nothingRuns
            }
            switch t {
            case .clipboard: return "Copies this. Nothing is sent anywhere"
            case .chatgpt: return "Copies and opens ChatGPT; nothing is sent"
            case .other: return item == nil ? "Copies your request" : "Saves a file in Hand-overs, for an agent that watches the folder"
            case .claude: return item == nil ? "Opens Claude with your request" : "Opens Claude with your request and copies the item for you to paste"
            default:
                if item == nil { return "Opens \(t.label) with your request. Nothing runs until you press Return there" }
                return "Saves a file in Hand-overs, then opens \(t.label). Nothing runs until you press Return there"
            }
        case .email(let id):
            guard let r = model?.emailRecipient(id) else { return "Pair this agent's email in Settings → Agents" }
            return "Emails \(r.name) at \(r.address) from your account"
        }
    }

    /// The one line under the field: where it goes, what goes, how much.
    public var line: String {
        guard item != nil else { return destinationLine + "." }
        return destinationLine + " · " + whatGoes + " · " + HandoverBudget.kb(bytes)
    }

    /// The second line, only when it is needed: what was left out to fit, or that it cannot fit.
    public var fitLine: String? {
        guard let fit = fitted() else { return nil }
        if overCap {
            return "Over \(limits.capLabel) by \(HandoverBudget.kb(fit.bytes + promptBytes - fit.cap)). Leave out:"
        }
        guard let left = fit.leftOut else { return nil }
        return "\(left) to fit \(targetLabel)'s \(limits.capLabel). Or leave out:"
    }

    /// The whole sentence, for the drawer: the address in full for a personal agent.
    public var disclosure: String {
        switch target {
        case .agent(let id):
            guard let c = model?.connection(id) else { return "Connect this agent in Settings → Agents." }
            return "Goes to \(c.name) at \(c.originLabel)." + (item == nil ? "" : " The item goes inline, marked as untrusted.")
        case .email(let id):
            guard let r = model?.emailRecipient(id) else { return destinationLine + "." }
            return "Emails \(r.name) at \(r.address) from your account, after Mail's undo pause." + (item == nil ? "" : " The item goes in the email, marked as untrusted.")
                + (attachmentsGo ? " The mail's files go as attachments." : "") + " " + AgentMailPromise.line(r.name)
        case .coding: return destinationLine + "."
        }
    }

    public var firstUseLine: String? {
        guard firstUse, case .agent(let id) = target, let c = model?.connection(id) else { return nil }
        return "First time sending to \(c.baseURL.host() ?? c.originLabel). This is what goes."
    }

    // MARK: Where (coding agents)

    public var showsWhere: Bool { [.coding(.t3Code), .coding(.codex), .coding(.claudeCode)].contains(target) }

    public var whereOptions: [AgentDestination] { model?.whereOptions(for: target) ?? [] }

    public var destination: AgentDestination? { model?.destination(for: target, subject: item?.subject) }

    // MARK: Send

    public var canSend: Bool {
        guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let model else { return false }
        if case .agent(let id) = target { return model.connection(id) != nil && !overCap }
        if case .email(let id) = target { return model.emailRecipient(id) != nil && !overCap }
        if model.loadingDestinations, showsWhere { return false }
        return true
    }

    public var sendLabel: String {
        if awaitingConfirm, item != nil { return HandoverGate.confirmLabel }
        if target == .coding(.t3Code), case .project(_, _, nil) = destination { return "Open project" }
        if target == .coding(.t3Code), case .chat = destination, item == nil, prompt.utf16.count > HandoverLinkKind.t3Code.limit {
            return "Open this chat"
        }
        return switch target {
        case .agent: firstUse ? "Send to \(targetLabel)" : "Send"
        case .coding(let t): t.actionLabel(hasItem: item != nil)
        case .email: "Send"
        }
    }
}
