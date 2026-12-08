// Agent questions, slice 3 (docs/proposals/2026-12-04-agent-questions-fable.md, section 2; MEMORY.md 2026-12-04 "Agent
// questions decisions"): one vocabulary for the Agents page, the sidebar and the Brief.
//   Needs you  a confirmed question or approval is waiting, or a run stopped: the sidebar shows a count.
//   New        an answer not read yet, or a question only guessed from a transcript: a plain dot.
//   Handled    replied, answered in the agent's own app, archived, dismissed, or read: no cue; History keeps a line.
// Needs you outranks New: one cue at a time on the sidebar. Working is not a state: it asks nothing of the owner.
// A request answered in the agent's own app moves to Handled by itself, with "Answered in T3 Code" in History; a failed
// or partial read never counts as an answer.

import Foundation
import CounterphaseCore
import CounterphaseStore

/// Where an item stands for the owner.
public enum AgentItemState: String, Sendable, Hashable {
    case needsYou, new, handled

    /// A status row's state. `seen`: the row's guessed question has been on screen.
    public static func of(_ s: AgentStatus, seen: Bool, now: Date) -> AgentItemState {
        switch s.state {
        case .needsYou: return .needsYou
        case .stopped: return now.timeIntervalSince(s.ts) < 86_400 ? .needsYou : .handled
        case .replied where s.guess != nil: return seen ? .handled : .new
        default: return .handled
        }
    }
}

/// A request seen waiting at the last read: enough to write its History line once it is gone.
public struct WaitingRequest: Sendable, Hashable {
    public var agentKey: String
    /// "T3 Code", "Hermes": where it can be answered.
    public var app: String
    public var source: AgentStatus.Source
    /// The status row it belongs to (History opens it).
    public var statusID: String
    /// The chat's name, for History's dim detail.
    public var title: String
}

extension AgentsModel {
    // MARK: Guesses

    static let seenGuessesKey = "agents.seenGuesses"

    /// A guessed question's key: its thread and the turn's time, so a later guess in the same chat is new again.
    func guessKey(_ s: AgentStatus) -> String { "guess:\(s.doneKey)@\(Int(s.ts.timeIntervalSince1970))" }

    func isSeenGuess(_ s: AgentStatus) -> Bool { page.seenGuesses[guessKey(s)] != nil }

    /// A guessed question has been on screen: Handled, with a History line ("Read").
    public func markGuessSeen(_ s: AgentStatus) {
        guard s.guess != nil, !isSeenGuess(s) else { return }
        let cutoff = now().timeIntervalSince1970 - AgentHistoryEntry.keep
        page.seenGuesses = page.seenGuesses.filter { $0.value >= cutoff }
        page.seenGuesses[guessKey(s)] = now().timeIntervalSince1970
        page.saveSeenGuesses?(page.seenGuesses)
    }

    /// A row's three-state answer.
    public func itemState(_ s: AgentStatus) -> AgentItemState {
        AgentItemState.of(s, seen: isSeenGuess(s), now: now())
    }

    // MARK: Counts for the sidebar and the Brief

    /// Everything waiting on the owner: each confirmed request (a row with three waiting counts three), a stopped run,
    /// a personal agent's question and an email assistant's ask.
    public var needsYouCount: Int {
        needsYouCount(in: visible)
    }

    private func needsYouCount(in items: [AgentStatus]) -> Int {
        let t = now()
        let ids = Set(items.map(\.id))
        let rows = items.filter { s in
            guard AgentItemState.of(s, seen: true, now: t) == .needsYou else { return false }
            // A helper counts unless its parent is in view (then the parent's card carries it).
            return s.parentID.map { !ids.contains($0) } ?? true
        }
        let coding = rows.reduce(0) { $0 + max(1, $1.requests.filter(\.confirmed).count) }
        return coding + (personal?.brief.questions.count ?? 0) + (personal?.assistants.asks.count ?? 0)
    }

    /// Guessed questions not seen yet.
    public var unseenGuesses: [AgentStatus] {
        visible.filter { $0.parentID == nil && $0.guess != nil && itemState($0) == .new }
    }

    /// The sidebar's cue beside Agents: a count while anything needs you, else a plain dot (with its hover) for
    /// something new, else nothing.
    public var sidebarCue: (count: Int, dot: String?) {
        let items = visible
        let n = needsYouCount(in: items)
        if n > 0 { return (n, nil) }
        if let a = dispatch?.unviewedAnswers.first { return (0, "\(a.agent) answered. Open Agents to read it.") }
        if let g = items.first(where: { $0.parentID == nil && $0.guess != nil && itemState($0) == .new }) { return (0, "\(g.agent) may be asking something. Open Agents to read it.") }
        if !page.fixtureExchanges.isEmpty, let id = unviewedAnswers.first, let e = exchange(id) {
            return (0, "\(e.agentName) answered. Open Agents to read it.")
        }
        return (0, nil)
    }

    /// Hover for the count.
    public var needsYouHelp: String {
        let n = needsYouCount
        return n == 1 ? "One thing is waiting for you in Agents" : "\(n) things are waiting for you in Agents"
    }

    /// While a question waits, agents are read every 5 seconds, so an answer given in the agent's own app clears the
    /// card promptly.
    public var waitingOnYou: Bool { visible.contains { $0.state == .needsYou && !$0.requests.isEmpty } }

    // MARK: Answered elsewhere

    /// After each read: requests that were waiting and are gone from a source that was read in full are Handled. One
    /// Counterphase sent writes what it sent; any other writes "Answered in <app>". A failed read changes nothing.
    func noteHandledRequests() {
        var current: [String: WaitingRequest] = [:]
        for s in visible where s.state == .needsYou {
            for r in s.requests {
                current[r.id] = WaitingRequest(agentKey: s.source.agentKey ?? AgentConnections.key(s.agent), app: s.agent, source: s.source,
                                               statusID: s.id, title: s.ownTitle)
            }
        }
        let t = now()
        for (id, w) in page.waiting where current[id] == nil {
            // Never from a read that failed or was cut short: keep it as it was.
            if snapshot.failed.contains(w.source) { current[id] = w; continue }
            let line = page.sentAnswers.removeValue(forKey: id) ?? "Answered in \(w.app)"
            let entry = AgentHistoryEntry(agent: w.agentKey, stream: "question:" + id, day: AgentHistoryEntry.day(t, calendar: calendar),
                                          ts: t, line: line, title: w.title, ref: w.statusID)
            page.handledEntries.removeAll { $0.stream == entry.stream }
            page.handledEntries.append(entry)
            for key in page.drafts.keys where key == id || key.contains("|\(id)|") {
                page.drafts.removeValue(forKey: key)
            }
        }
        if page.handledEntries.count > 200 { page.handledEntries.removeFirst(page.handledEntries.count - 200) }
        page.waiting = current
    }
}
