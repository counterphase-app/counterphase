// Cues for a request in flight (owner, 4 December 2026: "Sent to Hermes ✓" and then nothing; "we need some kind of
// little cue somewhere that says the agent is working, and that you can view the answer in the agent"). One state per
// request, read from its `dispatch_send` row, drives every cue at the same density:
//   - the toast after Send ("Sent to Hermes · working on it. The answer will appear in Agents." · View);
//   - a chip on the item (reader, Mail rows, Brief cards): "With Hermes" with WorkingDots, then "Hermes answered · View"
//     or a calm "Hermes couldn't finish · View";
//   - WorkingDots beside Agents in the sidebar while anything runs, and a small dot there for an answer not yet seen;
//   - one line per request in the Brief's Your agents, the answer's short line from the one line-writer once done.
// Nothing promises a channel (email, Telegram): the answer is the run's output, read in place on the Agents page.

import SwiftUI
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch

/// The words, in one place.
public enum AgentRequestText {
    /// The toast after Send.
    public static func sent(_ agent: String) -> String { "Sent to \(agent) · working on it. The answer will appear in Agents." }

    /// "Hermes is working on 1 request" (the sidebar's hover).
    public static func working(_ agent: String, _ n: Int) -> String {
        "\(agent) is working on \(n) request" + (n == 1 ? "" : "s")
    }

    /// "‘Bentham and the panopt…’": a request's title, short and quoted.
    public static func quoted(_ title: String, max: Int = 28) -> String {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let short = t.count > max ? String(t.prefix(max - 1)).trimmingCharacters(in: .whitespaces) + "…" : t
        return "‘\(short.isEmpty ? "your request" : short)’"
    }

    /// "11:51" today, else "Tue 11:51".
    static func time(_ d: Date, now: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = calendar.isDate(d, inSameDayAs: now) ? "HH:mm" : "EEE HH:mm"
        return f.string(from: d)
    }
}

/// Where one request stands, for the cues.
public struct AgentRequestCue: Hashable, Sendable {
    public enum Phase: String, Hashable, Sendable {
        /// Saved and going out (the outbox is trying).
        case sending
        /// The agent took it and its run has not finished.
        case working
        /// The run completed: the answer is in Agents.
        case answered
        /// The run failed, was stopped or interrupted, the agent no longer knows it, or no answer came within a day.
        case couldNotFinish
        /// Never reached the agent (held or refused).
        case notSent
        /// May have reached the agent; no acknowledgement came back.
        case check
    }

    public var phase: Phase
    public var agent: String
    public var sendID: String
    public var sent: Date
    /// The request's short title.
    public var title: String
    /// The answer's short line (the line-writer's), when answered.
    public var line: String?
    /// Why it stopped, in plain words, when it did not finish or was not sent.
    public var problem: String?
    /// Still going out after an attempt that did not reach the agent: the outbox is trying again.
    public var retrying = false

    /// Dots while the agent has it.
    public var inFlight: Bool { phase == .sending || phase == .working }
    /// The run is over (answered or not): it counts towards the unseen dot on Agents.
    public var finished: Bool { phase == .answered || phase == .couldNotFinish }

    /// The state of `s`. A run with no answer after the 24-hour window is treated as one that could not finish.
    public static func of(_ s: DispatchSend, agent: String, line: String? = nil, now: Date) -> AgentRequestCue {
        let phase: Phase
        switch s.status {
        case .queued: phase = .sending
        case .held, .failed: phase = .notSent
        case .check: phase = .check
        case .sent:
            switch s.runStatus {
            case "completed"?: phase = .answered
            case "failed"?, "cancelled"?, "interrupted"?, "unknown"?: phase = .couldNotFinish
            default:
                phase = now.timeIntervalSince(s.firstSent ?? s.created) >= DispatchLimits.replayWindow ? .couldNotFinish : .working
            }
        }
        var problem: String?
        switch phase {
        case .couldNotFinish:
            problem = switch s.runStatus {
            case "cancelled"?: "The request was stopped."
            case "interrupted"?: "The run was interrupted."
            case "unknown"?: "\(agent) no longer knows this request."
            case "failed"?: s.error ?? "The run failed."
            default: "No answer after a day."
            }
        case .notSent, .check: problem = s.error
        default: break
        }
        var cue = AgentRequestCue(phase: phase, agent: agent, sendID: s.id, sent: s.firstSent ?? s.created, title: s.title,
                                  line: phase == .answered ? line : nil, problem: problem)
        cue.retrying = phase == .sending && s.attempts > 0 && !s.inFlight
        return cue
    }

    /// The strip in the item's slot (Agents/Dispatch/HandoverSlotViews.swift): one sentence saying where the request
    /// stands. Never "done" for something that did not reach the agent.
    public var stripText: String {
        switch phase {
        case .sending: retrying ? "Couldn't reach \(agent) yet. Trying again for 15 minutes." : "Sending to \(agent)…"
        case .working: "\(agent) is working on \(AgentRequestText.quoted(title))"
        case .answered: "\(agent) answered" + (line.map { ": \($0)" } ?? "")
        case .couldNotFinish: "\(agent) couldn't finish. \(problem ?? "The run failed.")"
        case .notSent: "Not sent to \(agent). \(problem ?? "It is still here.")"
        case .check: "This may have reached \(agent). No acknowledgement came back."
        }
    }

    /// The chip's words: "With Hermes", "Hermes answered", "Hermes couldn't finish", "Not sent to Hermes", "Check with Hermes".
    public var chipTitle: String {
        switch phase {
        case .sending, .working: "With \(agent)"
        case .answered: "\(agent) answered"
        case .couldNotFinish: "\(agent) couldn't finish"
        case .notSent: "Not sent to \(agent)"
        case .check: "Check with \(agent)"
        }
    }

    /// "View" after the title once there is something to look at; while it works the dots say enough.
    public var showsView: Bool { !inFlight }

    /// The chip's hover: when it went, what is happening, and what a click does.
    public func help(now: Date, calendar: Calendar = .current) -> String {
        let when = "Sent " + AgentRequestText.time(sent, now: now, calendar: calendar)
        switch phase {
        case .sending: return "\(when) · Sending to \(agent)… Click to see it in Agents."
        case .working: return "\(when) · \(agent) is working on it. Click to see it in Agents."
        case .answered:
            return "\(when) · \(agent) answered" + (line.map { ": \($0)." } ?? ".") + " Click to read the answer in Agents."
        case .couldNotFinish: return "\(when) · \(agent) couldn't finish. \(problem ?? "") Click to see it in Agents."
            .replacingOccurrences(of: "  ", with: " ")
        case .notSent, .check: return "\(when) · \(problem ?? "Not sent.") Click to see it in Agents."
        }
    }

    /// The Brief's line: "Hermes · working on ‘Bentham…’", then "Hermes · <the answer's short line>".
    public var briefText: String {
        switch phase {
        case .sending, .working: "\(agent) · working on \(AgentRequestText.quoted(title))"
        case .answered: "\(agent) · " + (line ?? "answered \(AgentRequestText.quoted(title))")
        case .couldNotFinish: "\(agent) couldn't finish \(AgentRequestText.quoted(title))"
        case .notSent: "Not sent to \(agent): \(AgentRequestText.quoted(title))"
        case .check: "Check with \(agent): \(AgentRequestText.quoted(title))"
        }
    }
}

// MARK: - Model

extension AgentSendModel {
    static let viewedKey = "agents.dispatch.viewed"

    /// Requests Counterphase writes for itself (the email set-up) have their own cue in Settings.
    static func ownRequest(_ s: DispatchSend) -> Bool { s.title == AgentMailSetup.title }

    public func cue(_ s: DispatchSend) -> AgentRequestCue {
        AgentRequestCue.of(s, agent: connection(s.agent)?.name ?? s.agent, line: writtenLine(s.id, agent: connection(s.agent)?.name ?? s.agent), now: now())
    }

    /// The chip on an item: its latest request from the last week, if any.
    public func cue(forItem key: String) -> AgentRequestCue? {
        guard let s = itemRequests[key], !Self.ownRequest(s), now().timeIntervalSince(s.created) < 7 * 86_400 else { return nil }
        return cue(s)
    }

    /// The owner's requests in the log with their state, newest first.
    var requestCues: [AgentRequestCue] { log.filter { !Self.ownRequest($0) }.map(cue) }

    /// Requests the agents are working on now.
    public var inFlightCount: Int { requestCues.filter(\.inFlight).count }

    /// The sidebar's hover beside Agents: "Hermes is working on 1 request"; nil when nothing runs.
    public var activityLine: String? {
        var counts: [(String, Int)] = []
        for c in requestCues where c.inFlight {
            if let i = counts.firstIndex(where: { $0.0 == c.agent }) { counts[i].1 += 1 } else { counts.append((c.agent, 1)) }
        }
        return counts.isEmpty ? nil : counts.map { AgentRequestText.working($0.0, $0.1) }.joined(separator: " · ")
    }

    /// Finished requests the owner has not looked at yet: a small dot on Agents.
    public var unviewedAnswers: [AgentRequestCue] { requestCues.filter { $0.finished && !viewed.contains($0.sendID) } }
    public var hasUnviewedAnswer: Bool { !unviewedAnswers.isEmpty }

    /// Your agents on the Brief: what runs now, then answers not seen yet, from the last day; at most three.
    public var briefRequests: [AgentRequestCue] { briefRequests(onBrief: []) }

    /// The same, without the requests whose item has a card or a row on the Brief: those show in the item's own slot,
    /// and a request is never listed twice. The Brief's own "Ask an agent" line shows its request in its slot too.
    public func briefRequests(onBrief keys: Set<String>) -> [AgentRequestCue] {
        let t = now()
        let own = Set(promptSends.values)
        return Array(log.filter { !Self.ownRequest($0) && t.timeIntervalSince($0.created) < DispatchLimits.replayWindow }
            .filter { s in !(s.item.map(keys.contains) ?? false) && !own.contains(s.id) }
            .map(cue).filter { $0.inFlight || ($0.finished && !viewed.contains($0.sendID)) }.prefix(3))
    }

    /// View: Agents, with that agent selected and the answer open in its Latest (`ShellModel.showAnswer(requestID:)`).
    /// Seeing it there clears its dot.
    public func view(_ id: String) {
        markViewed([id])
        showRequest?(id)
    }

    /// ⋯ Mark as new on the Agents page: the answer counts as unseen again (its dot comes back).
    public func markUnviewed(_ id: String) {
        loadViewed()
        guard viewed.contains(id) else { return }
        viewed.remove(id)
        try? store.setSetting(Self.viewedKey, json: Array(viewed).sorted())
    }

    /// Whether a finished request has been seen (the Agents page's "New" and the sidebar dot read this one set).
    public func isViewed(_ id: String) -> Bool {
        loadViewed()
        return viewed.contains(id)
    }

    /// An answer or a request that could not finish has been on screen: it counts as seen.
    public func markViewed(_ ids: [String]) {
        loadViewed()
        let finished = Set(ids.filter { id in
            guard let send = try? store.dispatchSend(id) else { return false }
            return cue(send).finished
        })
        guard !finished.isSubset(of: viewed) else { return }
        viewed.formUnion(finished)
        try? store.setSetting(Self.viewedKey, json: Array(viewed).sorted())
    }

    /// The first time (no setting yet), everything already finished counts as seen, so an update shows no old dot.
    func loadViewed() {
        guard !viewedLoaded else { return }
        viewedLoaded = true
        if let saved = (try? store.setting(Self.viewedKey, as: [String].self)) ?? nil {
            viewed = Set(saved)
        } else {
            viewed = Set(conversationSends.filter { cue($0).finished }.map(\.id))
            try? store.setSetting(Self.viewedKey, json: Array(viewed).sorted())
        }
    }

    /// While a run waits for its answer, its status is checked on `DispatchPolling`'s schedule (15 s at first, then
    /// backing off to two minutes, for at most a day); the watcher stops when nothing waits.
    func watch() {
        guard watches, watcher == nil else { return }
        watcher = Task { [weak self] in
            guard let engine = self?.engine, let next = await engine.nextCheck(), let sleep = self?.sleep, let now = self?.now() else {
                self?.watcher = nil
                return
            }
            await sleep(min(max(next.timeIntervalSince(now), 1), 300))
            guard let self, !Task.isCancelled else { return }
            await engine.checkRecent()
            watcher = nil          // reloadLog starts the next wait while a run is still waiting
            reloadLog()
        }
    }
}

// MARK: - Environment

private struct AgentRequestsKey: EnvironmentKey { static let defaultValue: AgentSendModel? = nil }

extension EnvironmentValues {
    /// Send to agent's model, for the request chips on items. Nil in the fixture shell.
    public var agentRequests: AgentSendModel? {
        get { self[AgentRequestsKey.self] }
        set { self[AgentRequestsKey.self] = newValue }
    }
}

// MARK: - Views

/// On an item with a request: "With Hermes" with dots, then "Hermes answered · View". Click opens it in Agents.
/// `compact` drops "· View" for the tight Mail rows; the chip never wraps.
public struct AgentRequestChip: View {
    @Environment(\.apPalette) private var p
    @Environment(\.agentRequests) private var model
    var key: String
    var compact: Bool

    public init(_ key: String, compact: Bool = false) { self.key = key; self.compact = compact }

    public var body: some View {
        if let model, let cue = model.cue(forItem: key) {
            AgentRequestChipView(cue: cue, compact: compact, help: cue.help(now: model.now())) { model.view(cue.sendID) }
        }
    }
}

struct AgentRequestChipView: View {
    @Environment(\.apPalette) private var p
    var cue: AgentRequestCue
    var compact = false
    var help: String
    var action: () -> Void

    private var tint: Color {
        switch cue.phase {
        case .sending, .working: p.agents
        case .answered: p.voice
        case .couldNotFinish, .notSent, .check: p.dim
        }
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Text(cue.chipTitle).lineLimit(1)
                if cue.inFlight {
                    WorkingDots(tint: tint, size: 3.5)
                } else if cue.showsView && !compact {
                    Text("·").foregroundStyle(tint.opacity(0.6))
                    Text("View").fontWeight(.semibold)
                }
            }
            .font(APType.chip).foregroundStyle(tint)
            .padding(.horizontal, 8).padding(.vertical, 1)
            .background(Capsule().fill(tint.opacity(0.13)))
            .fixedSize()
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityLabel(Text(cue.chipTitle))
        .accessibilityHint(Text(help))
    }
}

/// Your agents on the Brief: groups multiple finished answers from the same agent into one calm summary row
/// (keeping in-flight requests visible), with one-click View and Dismiss (`markViewed`).
struct BriefSentRequests: View {
    @Environment(\.apPalette) private var p
    var model: AgentSendModel
    var title: String
    var showHeader: Bool
    /// The keys of the items shown on the Brief: their requests show on the items, not here as well.
    var onBrief: Set<String> = []
    var openTab: () -> Void

    struct SummaryGroup: Identifiable {
        var id: String
        var lead: AgentRequestCue
        var all: [AgentRequestCue]
        var sendIDs: [String] { all.map(\.sendID) }

        var summaryText: String {
            guard all.count > 1, lead.phase == .answered else {
                if lead.phase == .answered, let line = lead.line, !line.isEmpty {
                    return "\(lead.agent) answered — \(line)"
                }
                return lead.briefText
            }
            // Pick the most substantive topic (skip tiny greetings like "whats up" / "morning" when a real topic exists).
            let substantive = all.max(by: { ($0.line ?? $0.title).count < ($1.line ?? $1.title).count }) ?? lead
            let topic = (substantive.line?.isEmpty == false ? substantive.line! : substantive.title)
            let clipped = topic.count > 56 ? String(topic.prefix(53)) + "…" : topic
            return "\(lead.agent) answered \(all.count) messages — \(clipped)"
        }
    }

    private func grouped(_ cues: [AgentRequestCue]) -> [SummaryGroup] {
        var out: [SummaryGroup] = []
        var finishedByAgent: [String: [AgentRequestCue]] = [:]
        var agentOrder: [String] = []
        for c in cues {
            if c.inFlight {
                out.append(SummaryGroup(id: c.sendID, lead: c, all: [c]))
            } else {
                if finishedByAgent[c.agent] == nil { agentOrder.append(c.agent) }
                finishedByAgent[c.agent, default: []].append(c)
            }
        }
        for agent in agentOrder {
            if let list = finishedByAgent[agent], let first = list.first {
                out.append(SummaryGroup(id: "group:\(agent):\(first.sendID)", lead: first, all: list))
            }
        }
        return out
    }

    var body: some View {
        let cues = model.briefRequests(onBrief: onBrief)
        if !cues.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                if showHeader {
                    SectionHeader(icon: .agents, title: title, subtitle: "What you sent to your agents", tint: p.agents, link: "Agents",
                                  onLink: openTab)
                        .padding(.bottom, 4)
                }
                ForEach(grouped(cues)) { g in BriefSentRequestRow(model: model, group: g) }
            }
        }
    }
}

struct BriefSentRequestRow: View {
    @Environment(\.apPalette) private var p
    var model: AgentSendModel
    var group: BriefSentRequests.SummaryGroup
    @State private var hover = false

    private var cue: AgentRequestCue { group.lead }

    var body: some View {
        HStack(spacing: 10) {
            Button {
                model.markViewed(group.sendIDs)
                model.view(cue.sendID)
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: cue.phase == .answered ? "text.bubble" : cue.inFlight ? "paperplane" : "exclamationmark.bubble")
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(cue.phase == .answered ? p.voice : p.agents)
                        .frame(width: 26, height: 26)
                        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.agents.opacity(0.12)))
                    Text(group.summaryText)
                        .font(.system(size: 13.5))
                        .foregroundStyle(hover ? p.ink : p.text)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    if cue.inFlight || model.writingLines.contains(cue.sendID) { WorkingDots(tint: p.agents, size: 4) }
                    Spacer(minLength: 4)
                    if cue.showsView { Text("View").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.agents).fixedSize() }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if !cue.inFlight {
                Button {
                    withAnimation(.easeOut(duration: 0.16)) {
                        model.markViewed(group.sendIDs)
                    }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(hover ? p.dim : p.faint)
                        .frame(width: 22, height: 22)
                        .background(Circle().fill(hover ? p.card2 : Color.clear))
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Dismiss from Brief (stays in Agents)")
                .accessibilityLabel(Text("Dismiss \(cue.agent) summary from Brief"))
            }
        }
        .padding(.horizontal, 4)
        .onHover { hover = $0 }
        .help(cue.help(now: model.now()))
    }
}
