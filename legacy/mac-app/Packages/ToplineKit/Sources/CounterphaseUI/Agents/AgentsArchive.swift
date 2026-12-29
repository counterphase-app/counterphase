// Putting an answer away (owner's decisions, 4 December 2026; docs/proposals/2026-12-04-agents-polish-astra.md for the
// lifecycle). **Archive** (E) means "I'm done reading this result": it marks the answer seen (the row dot, the sidebar
// dot and the Brief's "Your agents" line go at once, through the outbox's one `viewed` set). The next result takes
// Latest; with none, "All caught up." The answer stays in the agent's conversation history with Restore. It is local reading intent only: nothing is
// sent to the agent, and a coding agent's own Mark done is separate. ⋯ Delete removes the stored answer (and its
// History line) from this Mac once the Undo bar goes.
//
// Identity: a request by its id ("request:<id>"); a coding turn by its source, thread and finish time
// ("turn:<source>:<thread>@<seconds>"), so a later turn in the same chat appears normally. Kept in the setting
// `agents.archived` (key → when), 30 days.

import Foundation
import CounterphaseCore
import CounterphaseStore
#if os(macOS)
import AppKit
#endif

/// Everything a bulk conversation tidy-up hid, so Undo puts every single item back cleanly.
public struct AgentsBulkClear: Equatable, Sendable {
    public struct PostKey: Equatable, Sendable, Hashable {
        public var agent: String
        public var postID: String
        public init(agent: String, postID: String) { self.agent = agent; self.postID = postID }
    }
    /// Archive keys newly added to `page.archived` (requests, turns, sends, replies, mails).
    public var archiveKeys: [String] = []
    /// Personal-agent posts marked dismissed locally.
    public var posts: [PostKey] = []
    /// Requests that were unviewed before clearing, so Undo restores their unread dot.
    public var unviewedRequestIDs: [String] = []
    public init(archiveKeys: [String] = [], posts: [PostKey] = [], unviewedRequestIDs: [String] = []) {
        self.archiveKeys = archiveKeys; self.posts = posts; self.unviewedRequestIDs = unviewedRequestIDs
    }
}

/// What Undo takes back: one archive, or one delete not yet carried out.
public struct AgentsUndo: Equatable, Sendable {
    /// `dismiss`: off Needs you (and the Brief) until the agent changes it; `key` is its dismiss key (7 December 2026).
    /// `post`: an agent's post cleared from its conversation (the store's dismissed flag; PersonalAgentsModel).
    /// `failedSend`: a failed email send cleared from an agent's conversation (AgentEmailOutbox).
    /// `bulkClear`: a conversation tidy-up (older than today, older than 7 days, or all), local-only.
    public enum Kind: Sendable { case archive, delete, dismiss, post, failedSend, bulkClear }
    public var kind: Kind
    /// "Answer archived.", "Deleted from this Mac."
    public var text: String
    /// The archive key.
    public var key: String
    /// The request it was (nil for a coding turn).
    public var requestID: String?
    /// It had not been seen: Undo brings its dots back.
    public var wasUnviewed: Bool
    /// What Latest showed before.
    public var opened: String?
    /// A fresh bar each time (the view's 8-second timer keys on it).
    public var serial: Int
    /// A dismiss: the mark it replaced, put back by Undo (nil: none).
    public var previous: Double? = nil
    /// A cleared failed send, put back by Undo.
    public var failedSend: AgentEmailSend? = nil
    /// A bulk tidy-up, put back by Undo.
    public var bulkClear: AgentsBulkClear? = nil
}

public enum AgentArchive {
    public static let key = "agents.archived"
    /// Marks are kept this long, like History.
    public static let keep: TimeInterval = AgentHistoryEntry.keep
    /// The Undo bar stays this long.
    public static let barSeconds: Double = 8

    public static func key(request id: String) -> String { "request:" + id }

    public static func key(turn s: AgentStatus) -> String { "turn:\(s.doneKey)@\(Int(s.ts.timeIntervalSince1970))" }

    public static func key(entry id: String) -> String { "entry:" + id }

    public static func load(from store: CounterphaseStore) -> [String: Double] {
        ((try? store.setting(key, as: [String: Double].self)) ?? nil) ?? [:]
    }

    /// Writes the marks (older than 30 days dropped). False when the write failed: the answer stays where it was.
    public static func save(_ marks: [String: Double], to store: CounterphaseStore) -> Bool {
        (try? store.setSetting(key, json: marks)) != nil
    }

    static func pruned(_ marks: [String: Double], now: Date) -> [String: Double] {
        let cutoff = now.timeIntervalSince1970 - keep
        return marks.filter { $0.value >= cutoff }
    }
}

extension AgentsModel {
    // MARK: State

    /// A coding agent has a finished turn archived in the window its page shows (its Latest reads "All caught up.").
    func hasArchivedTurn(of key: String) -> Bool {
        let t = now()
        return visible.contains { belongs($0, to: key) && $0.parentID == nil && [.replied, .done].contains($0.state)
            && AgentTier.of($0, now: t) == .recent && isArchived($0) }
    }

    func isArchived(_ e: AgentExchange) -> Bool { page.archived[AgentArchive.key(request: e.id)] != nil }
    func isArchived(_ s: AgentStatus) -> Bool { page.archived[AgentArchive.key(turn: s)] != nil }
    public func isArchived(requestID id: String) -> Bool { page.archived[AgentArchive.key(request: id)] != nil }

    /// Only a finished result can be archived: never a request still waiting, nor one that failed (those keep their own
    /// controls).
    func canArchive(_ e: AgentExchange) -> Bool { e.hasAnswer || e.state == .finished }

    /// Hover help for Archive.
    func archiveHelp(_ name: String) -> String {
        historyDays > 0 ? "Done reading. It leaves \(name)'s page and stays in History, where Restore brings it back. Only on this Mac; \(name) isn't told."
            : "Hide this answer here. Undo is available after archiving. Only on this Mac; \(name) isn't told."
    }

    // MARK: Archive

    /// Archive an answer: seen, out of Latest, "Answer archived." with Undo.
    public func archive(requestID id: String) {
        guard let e = exchange(id), canArchive(e), !isArchived(e) else { return }
        let wasUnviewed = isUnviewed(e)
        let opened = page.opened
        guard setMark(AgentArchive.key(request: id), on: true) else { page.notice = "Couldn't archive it. Try again."; return }
        markSeen(requestID: id)
        if page.opened == id { page.opened = nil }
        page.newAbove = false
        showUndo(AgentsUndo(kind: .archive, text: "Answer archived.", key: AgentArchive.key(request: id), requestID: id,
                            wasUnviewed: wasUnviewed, opened: opened, serial: 0))
    }

    /// Archive a coding agent's finished turn (local only; its app's Mark done is separate).
    public func archive(turn s: AgentStatus) {
        let key = AgentArchive.key(turn: s)
        guard page.archived[key] == nil else { return }
        guard setMark(key, on: true) else { page.notice = "Couldn't archive it. Try again."; return }
        if t3Reading?.parent.id == s.id { endT3Reading() }
        showUndo(AgentsUndo(kind: .archive, text: "Archived.", key: key, requestID: nil, wasUnviewed: false, opened: page.opened, serial: 0))
    }

    /// Restore from History: back in its place on the agent's page, as seen.
    public func restore(requestID id: String) {
        guard setMark(AgentArchive.key(request: id), on: false) else { return }
        page.notice = nil
    }

    public func restore(turn s: AgentStatus) { _ = setMark(AgentArchive.key(turn: s), on: false) }

    /// A History row's Restore.
    func restore(_ l: EarlierLine) {
        switch l.target {
        case .exchange(let id): restore(requestID: id)
        case .status(let id): if let s = visible.first(where: { $0.id == id }) { restore(turn: s) }
        }
    }

    /// Whether a History row's entry is archived.
    func isArchived(_ l: EarlierLine) -> Bool {
        switch l.target {
        case .exchange(let id): return isArchived(requestID: id)
        case .status(let id): return visible.first { $0.id == id }.map(isArchived) ?? false
        }
    }

    // MARK: Delete

    /// ⋯ Delete: the stored answer leaves this Mac (with its History line) once the Undo bar goes.
    public func delete(requestID id: String) {
        guard let e = exchange(id), e.state != .waiting else { return }
        let wasUnviewed = isUnviewed(e)
        let opened = page.opened
        commitPendingDelete()
        page.pendingDelete = id
        if page.opened == id { page.opened = nil }
        showUndo(AgentsUndo(kind: .delete, text: "Deleted from this Mac.", key: AgentArchive.key(request: id), requestID: id,
                            wasUnviewed: wasUnviewed, opened: opened, serial: 0))
    }

    /// Carries out a delete whose Undo bar has gone.
    func commitPendingDelete() {
        guard let id = page.pendingDelete else { return }
        page.pendingDelete = nil
        let e = page.fixtureExchanges.first { $0.id == id } ?? exchangeIncludingHidden(id)
        if let e {
            page.deleteHistory?(rowKey(dispatch: e.agent), "request:" + id, AgentHistoryEntry.day(e.ts, calendar: calendar))
            page.historyEntries?.removeAll { $0.stream == "request:" + id }
        }
        page.fixtureExchanges.removeAll { $0.id == id }
        dispatch?.forget(id)
        if page.archived[AgentArchive.key(request: id)] != nil { _ = setMark(AgentArchive.key(request: id), on: false) }
    }

    #if os(macOS)
    /// The undo window ends when the app quits, even if the Agents view has been closed.
    func observePendingDeleteOnQuit(in centre: NotificationCenter) -> any NSObjectProtocol {
        centre.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.page.pendingDelete != nil else { return }
                self.page.undo = nil
                self.commitPendingDelete()
            }
        }
    }
    #endif

    // MARK: Undo

    func showUndo(_ u: AgentsUndo) {
        if page.undo?.kind == .delete, u.kind != .delete { commitPendingDelete() }
        var u = u
        u.serial = (page.undo?.serial ?? 0) + 1
        page.undo = u
    }

    /// Undo (the bar, Z or ⌘Z): exactly what was there, New included.
    public func undoLast() {
        guard let u = page.undo else { return }
        page.undo = nil
        switch u.kind {
        case .archive:
            _ = setMark(u.key, on: false)
        case .delete:
            if page.pendingDelete == u.requestID { page.pendingDelete = nil }
        case .dismiss:
            restoreDismissal(u.key, previous: u.previous)
        case .post:
            personal?.undoDismiss()
        case .failedSend:
            if let s = u.failedSend { email?.restore(s) }
        case .bulkClear:
            if let b = u.bulkClear {
                _ = setMarks(b.archiveKeys, on: false)
                if !b.posts.isEmpty {
                    personal?.setPostsDismissed(b.posts.map { ($0.agent, $0.postID) }, dismissed: false)
                }
                for id in b.unviewedRequestIDs { markNew(requestID: id) }
            }
        }
        if u.wasUnviewed, let id = u.requestID { markNew(requestID: id) }
        page.opened = u.opened
    }

    /// The bar went (its time ran out, or ×): a delete is carried out now.
    public func dismissUndo() {
        guard page.undo != nil else { return }
        page.undo = nil
        commitPendingDelete()
    }

    // MARK: Store

    /// Sets or clears a mark and saves; false when the save failed (nothing changes).
    func setMark(_ key: String, on: Bool) -> Bool {
        setMarks([key], on: on)
    }

    /// Sets or clears multiple marks in a single write; false when the save failed (nothing changes).
    func setMarks(_ keys: [String], on: Bool) -> Bool {
        guard !keys.isEmpty else { return true }
        var next = AgentArchive.pruned(page.archived, now: now())
        let ts = now().timeIntervalSince1970
        for key in keys {
            if on { next[key] = ts } else { next.removeValue(forKey: key) }
        }
        if let save = page.saveArchived, !save(next) { return false }
        page.archived = next
        return true
    }
}
