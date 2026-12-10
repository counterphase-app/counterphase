// Track (W): the one model behind follow-up tracking (docs/proposals/2026-12-09-mail-follow-up-tracking-fable.md).
// Mail, the Brief and Agenda read the same trackers here; the chooser, the toast with Undo, the Brief card's buttons and
// the composer's "If no reply" switch all come through it. Local only: nothing is written to a mailbox except the
// Archive Track asks Mail for, through Mail's own guarded path and its Undo.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// What the chooser is deciding, for one mail.
public struct FollowUpDraft: Equatable, Sendable {
    public var item: MailItem
    public var mode: MailFollowUpMode
    /// The guess before any flip, so the line can say "instead".
    public var guessed: MailFollowUpMode
    public var account: String
    public var threadRoot: String
    public var counterparty: String
    public var counterpartyAddr: String
    /// Something to do: the reminder's title, editable before it is added.
    public var title: String
    /// A deadline the mail names ("by Friday"), for "On the day".
    public var deadline: Date?
    /// The tracker already on this mail, when the chooser reopened it (Stop tracking).
    public var existing: MailFollowUp?
}

/// The toast after an action: "Waiting on Acme Repairs · check Fri 11 Dec · Undo".
public struct FollowUpNotice: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case tracked, stillWaiting, done, stopped, resolved }
    public var kind: Kind
    public var line: String
    /// The tracker as it was before, for Undo (nil: Undo removes `tracker`).
    public var before: MailFollowUp?
    public var tracker: MailFollowUp
    /// Track archived the mail: Undo moves it back too.
    public var archived: Bool
    public var serial: Int
}

/// Where a tracked mail sits in its conversation, from the store's mail as Mail has it.
public struct FollowUpContext: Equatable, Sendable {
    public var root: String
    public var lastIsMine: Bool
    public var everWrote: Bool
    public var counterparty: String
    public var counterpartyAddr: String

    public init(root: String, lastIsMine: Bool = false, everWrote: Bool = false, counterparty: String = "", counterpartyAddr: String = "") {
        self.root = root; self.lastIsMine = lastIsMine; self.everWrote = everWrote
        self.counterparty = counterparty; self.counterpartyAddr = counterpartyAddr
    }

    /// From Mail's items and conversation roots: the conversation is every mail with the same root on the account.
    public static func of(_ item: MailItem, items: [MailItem], roots: [Int64: String]) -> FollowUpContext {
        let root = roots[item.id].flatMap { $0.isEmpty ? nil : $0 } ?? item.mid
        let thread = items.filter { $0.account == item.account && (roots[$0.id] ?? $0.mid) == root } + [item]
        let newest = thread.max { ($0.ts, $0.id) < ($1.ts, $1.id) } ?? item
        let everWrote = thread.contains(where: \.mine) || item.replied
        let (name, addr): (String, String)
        if item.mine {
            let to = item.toLine.split(whereSeparator: { $0 == "," || $0 == " " || $0 == ";" })
                .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "<>")) }.first { $0.contains("@") } ?? ""
            let other = thread.first { !$0.mine && $0.addr.lowercased() == to.lowercased() }
            (name, addr) = (other?.from ?? Self.nameFromAddress(to), to.lowercased())
        } else {
            (name, addr) = (item.from, item.addr.lowercased())
        }
        return FollowUpContext(root: root, lastIsMine: newest.mine, everWrote: everWrote, counterparty: name, counterpartyAddr: addr)
    }

    /// "acme-repairs.example" from "bookings@acme-repairs.example", for a sent mail with no name on record.
    static func nameFromAddress(_ addr: String) -> String {
        guard let domain = addr.split(separator: "@").last, addr.contains("@") else { return addr }
        return String(domain)
    }
}

@MainActor @Observable
public final class FollowUpCenter {
    /// Open trackers, soonest check-in first. Closed ones leave at once.
    public private(set) var trackers: [MailFollowUp] = []
    public private(set) var draft: FollowUpDraft?
    /// Pick…'s day picker is open over the chooser.
    public var picking = false
    public private(set) var notice: FollowUpNotice?
    /// One plain line for the status bar.
    public var status = ""
    /// The reply mids that closed a tracker lately (Mail's "The reply you were waiting for").
    public private(set) var answered: Set<String> = []

    @ObservationIgnored public var store: MailFollowUpStore?
    @ObservationIgnored public var now: @MainActor () -> Date
    public var calendar: Calendar
    /// Asks Mail to archive the mail (its guarded path, its Undo). Returns whether an archive was asked for.
    @ObservationIgnored public var archive: @MainActor (MailItem) -> Bool = { _ in false }
    /// Undoes Mail's last action (the archive Track asked for).
    @ObservationIgnored public var undoArchive: @MainActor () -> Void = {}
    /// Apple Reminders with a real alert (`EventKitReminderWriter`). Nil: Reminders cannot be written here.
    @ObservationIgnored public var reminders: (any ReminderWriting)?
    /// Track's to-do goes to Todoist instead when it is the ⇧T app (`TaskAppsModel.followUpApp`).
    @ObservationIgnored public var todoist: (@MainActor (_ title: String, _ due: Date, _ link: URL?) async throws -> String?)?
    /// Todoist is the ⇧T app right now.
    @ObservationIgnored public var prefersTodoist: @MainActor () -> Bool = { false }
    /// Opens the tracked mail; with a chase text, opens a reply with it in grey (never sent for you).
    @ObservationIgnored public var openMail: @MainActor (MailFollowUp, _ chase: String?) -> Void = { _, _ in }
    /// Where a mail sits in its conversation (the runtime reads Mail's roots).
    @ObservationIgnored public var context: @MainActor (MailItem) -> FollowUpContext = { FollowUpContext(root: $0.mid, counterparty: $0.from, counterpartyAddr: $0.addr) }
    /// Trackers changed: the Brief and Agenda read them again.
    @ObservationIgnored public var changed: @MainActor () -> Void = {}
    /// Content-free write log ("followup:track").
    @ObservationIgnored public var log: @MainActor (String) -> Void = { _ in }
    private var serial = 0

    public init(store: MailFollowUpStore? = nil, calendar: Calendar = .current, now: @escaping @MainActor () -> Date = { Date() }) {
        self.store = store; self.calendar = calendar; self.now = now
    }

    var nowStamp: Timestamp { Timestamp(now().timeIntervalSince1970) }

    // MARK: Reading

    /// Reads the open trackers (and lately answered replies) from the store.
    public func reload() {
        guard let store else { return }
        let fresh = (try? store.open()) ?? []
        let replies = (try? store.resolvedReplies(since: nowStamp - 7 * 86_400)) ?? []
        if fresh != trackers { trackers = fresh }
        if replies != answered { answered = replies }
        changed()
    }

    /// The open tracker on a mail (by Message-ID, else by conversation root).
    public func tracker(for item: MailItem, root: String? = nil) -> MailFollowUp? {
        trackers.first { $0.account == item.account && $0.msgID == item.mid }
            ?? root.flatMap { r in r.isEmpty ? nil : trackers.first { $0.account == item.account && $0.threadRoot == r } }
    }

    /// The tracker a reminder belongs to (an action tracker), for Open mail on reminder rows.
    public func tracker(reminderID: String) -> MailFollowUp? { trackers.first { $0.reminderID == reminderID } }

    public var briefCards: [MailFollowUp] { FollowUpSurface.briefCards(trackers, now: nowStamp) }
    public var folded: [MailFollowUp] { FollowUpSurface.folded(trackers, now: nowStamp) }
    public var waiting: [MailFollowUp] { FollowUpSurface.waitingList(trackers, now: nowStamp) }
    public var waitingLabel: String { FollowUpSurface.waitingLabel(trackers, now: nowStamp) }

    // MARK: The chooser

    /// W, the Track pill or a Brief mail card: opens the chooser with the smart guess.
    public func begin(for item: MailItem) {
        let ctx = context(item)
        let facts = ReplyFacts(fromAddr: item.addr, fromName: item.from, subject: item.subject, snippet: item.snippet,
                               listUnsub: item.bulk)
        let automated = !item.mine && AutoReplyDetector.isAutomated(facts)
        let text = [item.subject, item.action, item.snippet].filter { !$0.isEmpty }.joined(separator: "\n")
        let input = FollowUpGuessInput(mine: item.mine, lastIsMine: ctx.lastIsMine, automated: automated, replied: item.replied,
                                       needsAction: item.needs == .action, text: text, everWrote: ctx.everWrote)
        let mode = FollowUpModeGuess.guess(input, now: now(), calendar: calendar)
        let deadline = FollowUpDates.deadline(in: text, now: now(), calendar: calendar)
        let title = item.action.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? item.subject : item.action
        draft = FollowUpDraft(item: item, mode: mode, guessed: mode, account: item.account, threadRoot: ctx.root,
                              counterparty: ctx.counterparty, counterpartyAddr: ctx.counterpartyAddr,
                              title: String(title.prefix(200)), deadline: deadline, existing: tracker(for: item, root: ctx.root))
        picking = false
        status = "Track: ↩ the first time, 1–4 to pick, ⇥ to switch, Esc to cancel"
    }

    public var isChoosing: Bool { draft != nil }

    /// The four times for the chooser's mode, from now.
    public var choices: [FollowUpChoice] {
        guard let d = draft else { return [] }
        return FollowUpTiming.choices(for: d.mode, now: now(), calendar: calendar, deadline: d.deadline)
    }

    /// ⇥: Waiting on a reply ⇄ Something to do.
    public func flip() {
        guard var d = draft else { return }
        d.mode = d.mode.flipped
        draft = d
    }

    public func setTitle(_ title: String) { draft?.title = title }

    public func cancel() {
        draft = nil
        picking = false
        status = ""
    }

    /// 1–4 or a click.
    public func choose(_ n: Int) {
        guard let c = choices.first(where: { $0.number == n }) else { return }
        commit(due: c.date)
    }

    /// Pick…'s day and time; a time already gone is refused with a plain line.
    public func pick(_ date: Date) {
        guard date > now() else { status = "That time has passed; pick a later one"; return }
        commit(due: date)
    }

    /// Stop tracking from the chooser on a tracked mail.
    public func stopTracking() {
        guard let f = draft?.existing else { cancel(); return }
        cancel()
        close(f, as: .done, kind: .stopped, line: "Stopped tracking · \(f.subject.isEmpty ? f.who : f.subject)")
    }

    /// Keys while the chooser is open. Returns true: the chooser has the keyboard.
    public func handle(_ key: ShellKey) -> Bool {
        guard draft != nil else { return false }
        if picking {
            if key == .escape { picking = false; return true }
            return false
        }
        switch key {
        case .escape: cancel()
        case .enter: choose(1)
        case .left, .right, .char("\t"): flip()
        case .char("5"): picking = true
        case .char(let c) where Int(String(c)).map { (1...4).contains($0) } == true: choose(Int(String(c))!)
        default: break
        }
        return true
    }

    /// Writes the tracker; archives the mail out of the inbox (Undo brings it back); for Something to do, adds the
    /// linked reminder with its alert.
    func commit(due: Date) {
        guard let d = draft, let store else { cancel(); return }
        cancel()
        let nowTs = nowStamp
        var f = MailFollowUp(account: d.account, msgID: d.item.mid, threadRoot: d.threadRoot, mailID: d.item.id > 0 ? d.item.id : nil,
                             subject: d.item.subject, counterparty: d.counterparty, counterpartyAddr: d.counterpartyAddr, mode: d.mode,
                             dueAt: Timestamp(due.timeIntervalSince1970), createdAt: nowTs, sinceAt: d.item.mine ? d.item.ts : nowTs,
                             note: d.mode == .action ? d.title : "")
        do { f = try store.track(f) } catch { status = "Could not keep track of this: the store could not be written"; return }
        log("followup:track")
        let archived = d.item.inbox && !d.item.pinned ? archive(d.item) : false
        trackers.removeAll { $0.id == f.id || ($0.account == f.account && $0.msgID == f.msgID && $0.mode == f.mode) }
        trackers.append(f)
        trackers.sort { ($0.dueAt, $0.id) < ($1.dueAt, $1.id) }
        show(.tracked, FollowUpText.trackedLine(f, calendar: calendar), tracker: f, before: nil, archived: archived)
        changed()
        if f.mode == .action { addReminder(for: f, title: d.title, due: due) }
    }

    /// Something to do: one reminder with a real alert (or a Todoist task with `due_datetime`), linked both ways.
    private func addReminder(for f: MailFollowUp, title: String, due: Date) {
        let notes = FollowUpText.reminderNotes(mid: f.msgID)
        let link = MailIDs.openInMailURL(f.msgID)
        let reminders = reminders, todoist = prefersTodoist() ? todoist : nil, store = store
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (f.subject.isEmpty ? "Reply to \(f.who)" : f.subject) : title
        Task { [weak self] in
            var ref: String?
            do {
                if let todoist {
                    ref = try await todoist(clean, due, link)
                } else if let reminders {
                    ref = try await reminders.addReminder(title: clean, notes: notes, due: due, alarmMinutesBefore: 0, listID: nil)
                } else {
                    self?.status = "Kept here; Reminders cannot be written on this Mac"
                    return
                }
            } catch {
                self?.status = "Kept here; the reminder was not added: " + ((error as? LocalizedError)?.errorDescription ?? "Reminders refused it")
                return
            }
            guard let self, let ref else { return }
            try? store?.setReminder(f.id, reminderID: ref)
            if let i = self.trackers.firstIndex(where: { $0.id == f.id }) { self.trackers[i].reminderID = ref }
            self.changed()
        }
    }

    // MARK: The Brief card and Agenda's row

    /// Follow up: opens the original conversation with a polite chase in grey. Nothing is sent for you.
    public func followUp(_ f: MailFollowUp) {
        openMail(f, FollowUpText.chase(f, calendar: calendar))
    }

    /// Opens the tracked mail, nothing more (Agenda's row, the Waiting list).
    public func open(_ f: MailFollowUp) { openMail(f, nil) }

    /// Still waiting: three more working days; the card leaves.
    public func stillWaiting(_ f: MailFollowUp) {
        guard let store else { return }
        let until = Timestamp(FollowUpTiming.stillWaiting(now: now(), calendar: calendar).timeIntervalSince1970)
        do { try store.stillWaiting(f.id, until: until) } catch { status = "Could not move the check-in"; return }
        log("followup:move")
        var moved = f
        moved.dueAt = until
        moved.snoozeCount += 1
        replace(moved)
        show(.stillWaiting, "Still waiting · check again \(FollowUpText.day(until, calendar: calendar))", tracker: moved, before: f, archived: false)
        changed()
    }

    /// Done: stop tracking (they rang, or it no longer matters).
    public func done(_ f: MailFollowUp) {
        close(f, as: .done, kind: .done, line: "Done · stopped tracking \(f.subject.isEmpty ? f.who : f.subject)")
    }

    /// Moves the check-in (Agenda's Later on the row).
    public func move(_ f: MailFollowUp, to date: Date) {
        guard let store else { return }
        let due = Timestamp(date.timeIntervalSince1970)
        do { try store.move(f.id, to: due) } catch { return }
        log("followup:move")
        var moved = f
        moved.dueAt = due
        replace(moved)
        show(.stillWaiting, "Check moved to \(FollowUpText.day(due, calendar: calendar))", tracker: moved, before: f, archived: false)
        changed()
    }

    private func close(_ f: MailFollowUp, as status: MailFollowUpStatus, kind: FollowUpNotice.Kind, line: String) {
        guard let store else { return }
        do { try store.setStatus(f.id, status, at: nowStamp) } catch { self.status = "Could not stop tracking"; return }
        log("followup:close")
        trackers.removeAll { $0.id == f.id }
        show(kind, line, tracker: f, before: f, archived: false)
        changed()
    }

    private func replace(_ f: MailFollowUp) {
        if let i = trackers.firstIndex(where: { $0.id == f.id }) { trackers[i] = f } else { trackers.append(f) }
        trackers.sort { ($0.dueAt, $0.id) < ($1.dueAt, $1.id) }
    }

    private func show(_ kind: FollowUpNotice.Kind, _ line: String, tracker: MailFollowUp, before: MailFollowUp?, archived: Bool) {
        serial += 1
        notice = FollowUpNotice(kind: kind, line: line, before: before, tracker: tracker, archived: archived, serial: serial)
        status = line
        let s = serial
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            if self?.notice?.serial == s { self?.notice = nil }
        }
    }

    public func dismissNotice() { notice = nil }

    /// Undo on the toast: the tracker as it was (or gone, for a new one), and the mail back in the inbox.
    public func undo() {
        guard let n = notice, let store else { return }
        notice = nil
        if let before = n.before {
            try? store.restore(before)
            if before.isOpen { replace(before) } else { trackers.removeAll { $0.id == before.id } }
        } else {
            try? store.remove(n.tracker.id)
            trackers.removeAll { $0.id == n.tracker.id }
        }
        if n.archived { undoArchive() }
        status = n.kind == .tracked ? "Not tracking it" : "Back as it was"
        changed()
    }

    // MARK: The composer and the watcher

    /// The composer's "If no reply, track (+2d)": called once the mail has actually left (after the undo pause).
    @discardableResult
    public func trackSent(account: String, mid: String, root: String, mailID: Int64?, subject: String, to name: String, addr: String,
                          sentAt: Date) -> MailFollowUp? {
        guard let store, !mid.isEmpty || !root.isEmpty else { return nil }
        let due = FollowUpTiming.composerDefault(now: sentAt, calendar: calendar)
        let f = MailFollowUp(account: account, msgID: mid.isEmpty ? root : mid, threadRoot: root, mailID: mailID, subject: subject,
                             counterparty: name, counterpartyAddr: addr, mode: .waitingForReply, dueAt: Timestamp(due.timeIntervalSince1970),
                             createdAt: Timestamp(sentAt.timeIntervalSince1970))
        guard let saved = try? store.track(f) else { return nil }
        log("followup:track")
        replace(saved)
        status = "Sent · " + FollowUpText.trackedLine(saved, calendar: calendar)
        changed()
        return saved
    }

    /// After a sync: open Waiting trackers against the store's newer mail. A real reply closes a tracker quietly; an
    /// automatic one never does. Reads and writes off the main thread; returns the closed trackers.
    @discardableResult
    public func watch(own: Set<String>) async -> [MailFollowUp] {
        guard let store else { return [] }
        let now = nowStamp
        let (open, closed, didChange) = await Task.detached(priority: .utility) { () -> ([MailFollowUp], Set<Int64>, Bool) in
            let open = (try? store.open()) ?? []
            guard open.contains(where: { $0.mode == .waitingForReply }) else { return (open, [], false) }
            let messages = (try? store.watchMessages(for: open, own: own)) ?? []
            let changes = FollowUpWatcher.evaluate(open, messages: messages, now: now)
            return (open, Set((try? store.apply(changes)) ?? []), !changes.isEmpty)
        }.value
        if didChange { log("followup:close") }
        reload()
        return open.filter { closed.contains($0.id) }
    }
}
