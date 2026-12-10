// Held back, a group at a time (owner, 2 December 2026): "Archive all" archives every mail in one Held back group in
// the real mailbox, one at a time through the same guarded path as Archive, after a confirmation that names the count;
// "Hide in Counterphase" hides them here only. Both have Undo. Only the Held back kinds and "Older than a week" have
// them, never the upper tiers' fold lines (Still to do, Earlier, "2 more new").

import Foundation
import CounterphaseCore
import CounterphaseMail

/// Archive all, asked and waiting for the click that confirms it. The ids are fixed when it is asked, so mail that
/// arrives while the confirmation shows is never included.
public struct HeldBulkRequest: Equatable, Sendable {
    public var cat: String
    public var ids: [Int64]
    public var question: String { HeldBulk.confirmQuestion(cat, count: ids.count) }
}

/// The toast after Archive all or Hide.
public struct HeldBulkNotice: Equatable, Sendable {
    public enum Tone: Equatable, Sendable { case working, done, failed }
    public var text: String
    public var tone: Tone
    public var canUndo: Bool
    /// Bumped for each new notice, so an old timer never closes a newer one.
    public var serial: Int
}

/// The words for Read later taking a mail out of the list.
public enum MailAside {
    public static let back = "Back in Mail"
}

/// What Undo takes back after a batch.
enum HeldBulkUndo: Equatable, Sendable {
    case archive(tokens: [UndoToken], cat: String)
    case hide(HideReceipt, cat: String)
    /// Read later took one mail out of the list (`MailViewModel.setAside`): Undo shows it and takes the save back.
    case aside(HideReceipt)
    /// Drag-and-drop (or "Move to…") between sections: Undo takes back the taught rule(s) and optimistic lane move.
    case dragSort(batches: [String], applied: [(Int64, MailChange)], restored: [(Int64, [MailChange])])
    /// A sender added to or removed from favourites (the star, `*`): Undo calls `MailViewModel.favouriteUndo`.
    case favourite

    static func == (a: HeldBulkUndo, b: HeldBulkUndo) -> Bool {
        switch (a, b) {
        case (.favourite, .favourite): true
        case (.archive(let t1, let c1), .archive(let t2, let c2)): t1 == t2 && c1 == c2
        case (.hide(let r1, let c1), .hide(let r2, let c2)): r1 == r2 && c1 == c2
        case (.aside(let r1), .aside(let r2)): r1 == r2
        case (.dragSort(let b1, let a1, let r1), .dragSort(let b2, let a2, let r2)):
            b1 == b2
                && a1.count == a2.count && zip(a1, a2).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
                && r1.count == r2.count && zip(r1, r2).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
        default: false
        }
    }
}

/// The words, pure so they are tested.
public enum HeldBulk {
    /// The groups that have Archive all and Hide: the Held back kinds and "Older than a week" (not Later, whose mail
    /// the reader put aside on purpose).
    public static func eligible(_ cat: String) -> Bool {
        cat == "older" || MailFeed.heldKinds.contains { $0.rawValue == cat }
    }

    /// "newsletters", "1 receipt", "mails older than a week".
    public static func noun(_ cat: String, count n: Int) -> String {
        let one = n == 1
        return switch cat {
        case "newsletter": one ? "newsletter" : "newsletters"
        case "notification": one ? "notification" : "notifications"
        case "promotion": one ? "promotion" : "promotions"
        case "receipt": one ? "receipt" : "receipts"
        case "delivery": one ? "delivery update" : "delivery updates"
        case "older": one ? "mail older than a week" : "mails older than a week"
        case "selected": one ? "message" : "messages"
        default: one ? "other mail" : "other mails"
        }
    }

    public static func confirmQuestion(_ cat: String, count n: Int) -> String {
        "Archive \(n) \(noun(cat, count: n)) in your mailbox?"
    }

    public static let confirmDetail = "They move to Archive, as with E on one mail. Mail that arrives now is not included."

    public static func progress(_ done: Int, of total: Int) -> String { "Archiving \(done) of \(total)…" }

    /// "Archived 12 newsletters", or "Archived 10 of 12; 2 could not be moved".
    public static func archived(_ out: BulkArchiveOutcome, cat: String) -> String {
        let total = out.archived.count + out.failed.count
        if out.failed.isEmpty { return "Archived \(total) \(noun(cat, count: total))" }
        if out.archived.isEmpty {
            let why = (out.firstError ?? "That did not work").trimmingCharacters(in: CharacterSet(charactersIn: ". "))
            return "\(why) · none of the \(total) was moved"
        }
        return "Archived \(out.archived.count) of \(total); \(out.failed.count) could not be moved"
    }

    public static func undoneArchive(_ out: BulkUndoOutcome) -> String {
        let total = out.restored.count + out.failed.count
        if out.failed.isEmpty { return "Back in the inbox: \(total)" }
        return "\(out.restored.count) of \(total) back in the inbox; \(out.failed.count) could not be moved back"
    }

    public static func hid(_ count: Int, cat: String) -> String {
        "Hid \(count) \(noun(cat, count: count)) in Counterphase · your mailbox is unchanged"
    }

    public static func shownAgain(_ count: Int) -> String { count == 1 ? "Showing it again" : "Showing all \(count) again" }

    public static let archiveHelp = "Archives every mail in this group in your mailbox. Asks first."
    public static let hideHelp = "Hides this group's mail in Counterphase only. The mail stays in your mailbox untouched."
}

extension MailViewModel {
    /// The selected row's group, when it is a Held back group and no mail is open, or the list sits beside the reader
    /// (E and H then act on the group).
    public var selectedHeldGroup: MailGroup? {
        guard !isReading || layout == .split, let g = selectedRow?.group, HeldBulk.eligible(g.cat) else { return nil }
        return g
    }

    /// E on a Held back group, the menu or the context menu: asks first (unless Settings → Mail switches off confirmation).
    public func beginArchiveAll(_ cat: String) {
        guard HeldBulk.eligible(cat), let g = rows.lazy.compactMap(\.group).first(where: { $0.cat == cat }), !g.items.isEmpty else { return }
        if let row = rows.first(where: { $0.group?.cat == cat }) { selectedIDForBulk(row.id) }
        bulkConfirm = HeldBulkRequest(cat: cat, ids: g.items.map(\.id))
        if !confirmBulkArchive {
            confirmArchiveAll()
        }
    }

    public func cancelArchiveAll() { bulkConfirm = nil }

    /// The confirmation's Archive: archives exactly the ids fixed when it was asked (those still shown), one at a time.
    public func confirmArchiveAll() {
        guard let request = bulkConfirm else { return }
        bulkConfirm = nil
        heldCue.advance()       // a Held back bulk action: Held back was seen
        let fixed = Set(request.ids)
        let targets = items.filter { fixed.contains($0.id) }
        guard !targets.isEmpty else { status = "Nothing left to archive there"; return }
        let total = targets.count
        let change = MailChange.action(.archive)
        for t in targets { overlay.add(change, to: t.id) }      // they leave at once; any that fail come back
        lastBulk = nil
        showBulk(HeldBulk.progress(0, of: total), tone: .working, canUndo: false)
        let actions = actions, overlay = overlay
        chained { [weak self] in
            let out = await actions.archiveAll(targets) { [weak self] done in
                self?.showBulk(HeldBulk.progress(done, of: total), tone: .working, canUndo: false)
            }
            for t in targets { overlay.remove(change, from: t.id) }
            guard let self else { return }
            let undoable = !out.undo.isEmpty
            self.lastBulk = undoable ? .archive(tokens: out.undo, cat: request.cat) : nil
            self.showBulk(HeldBulk.archived(out, cat: request.cat), tone: out.archived.isEmpty ? .failed : .done, canUndo: undoable)
        }
    }

    /// H on a Held back group, the menu or the context menu: hidden here at once, no confirmation; Undo in the toast.
    public func hideGroup(_ cat: String) {
        guard HeldBulk.eligible(cat), let g = rows.lazy.compactMap(\.group).first(where: { $0.cat == cat }), !g.items.isEmpty else { return }
        let ids = g.items.map(\.id)
        heldCue.advance()
        for id in ids { overlay.add(.hidden, to: id) }
        lastBulk = nil
        let actions = actions, overlay = overlay
        chained { [weak self] in
            do {
                let receipt = try await actions.hide(ids)
                guard let self else { return }
                self.lastBulk = .hide(receipt, cat: cat)
                self.showBulk(HeldBulk.hid(ids.count, cat: cat), tone: .done, canUndo: true)
            } catch {
                for id in ids { overlay.remove(.hidden, from: id) }
                self?.showBulk((error as? MailActionError)?.message ?? "Could not hide them; nothing was changed.", tone: .failed, canUndo: false)
            }
        }
    }

    /// Z or the toast's Undo after a batch: exactly those mails come back.
    public func undoBulk() {
        guard let last = lastBulk else { return }
        lastBulk = nil
        let actions = actions, overlay = overlay
        switch last {
        case .archive(let tokens, _):
            showBulk("Moving \(tokens.count) back…", tone: .working, canUndo: false)
            chained { [weak self] in
                let out = await actions.undoArchiveAll(tokens)
                self?.showBulk(HeldBulk.undoneArchive(out), tone: out.restored.isEmpty ? .failed : .done, canUndo: false)
            }
        case .aside(let receipt):
            let takeBack = asideUndo
            asideUndo = nil
            let line = takeBack?() ?? MailAside.back     // off the Reading list again (or as it was before)
            chained { [weak self] in
                do {
                    try await actions.unhide(receipt)
                    for id in receipt.ids { overlay.remove(.hidden, from: id) }
                    self?.showBulk(line, tone: .done, canUndo: false)
                } catch {
                    for id in receipt.ids { overlay.remove(.hidden, from: id) }
                    self?.showBulk((error as? MailActionError)?.message ?? "Could not show it again.", tone: .failed, canUndo: false)
                }
            }
        case .hide(let receipt, _):
            chained { [weak self] in
                do {
                    try await actions.unhide(receipt)
                    for id in receipt.ids { overlay.remove(.hidden, from: id) }
                    self?.showBulk(HeldBulk.shownAgain(receipt.ids.count), tone: .done, canUndo: false)
                } catch {
                    self?.lastBulk = last
                    self?.showBulk((error as? MailActionError)?.message ?? "Could not show them again.", tone: .failed, canUndo: true)
                }
            }
        case .dragSort(let batches, let applied, let restored):
            overlay.revertLaneChanges(removing: applied, restoring: restored)
            if !batches.isEmpty { taught?.undo(batches: batches, destination: .mail) }
            showBulk("Undone.", tone: .done, canUndo: false)
        case .favourite:
            let takeBack = favouriteUndo
            favouriteUndo = nil
            showBulk(takeBack?() ?? "Undone.", tone: .done, canUndo: false)
        }
    }

    /// The star or `*` changed a favourite: the toast says so with Undo, and Z takes it back.
    public func noteFavourite(_ line: String, undo: @escaping @MainActor () -> String) {
        lastBulk = .favourite
        favouriteUndo = undo
        showBulk(line, tone: .done, canUndo: true)
    }

    /// Any other change with its own Undo (an attribution correction): the toast says so, and Z takes it back.
    public func noteUndoable(_ line: String, undo: @escaping @MainActor () -> String) {
        noteFavourite(line, undo: undo)
    }

    /// Z on the Brief after a star there: takes the favourite back when it is still the last change.
    public func undoFavourite() {
        if case .favourite = lastBulk { undoBulk() }
    }

    /// Called when FeedbackCenter undid batches directly (e.g. ⌘Z or Settings): reverts matching drag-sort overlay.
    public func clearDragSortOverlay(for batches: [String]) {
        guard case .dragSort(let b, let applied, let restored) = lastBulk,
              !Set(b).isDisjoint(with: batches) else { return }
        lastBulk = nil
        overlay.revertLaneChanges(removing: applied, restoring: restored)
        showBulk("Undone.", tone: .done, canUndo: false)
    }

    public func dismissBulkNotice() {
        guard bulkNotice?.tone != .working else { return }
        bulkNotice = nil
    }

    /// E and H on a selected Held back group; Return and Esc while its confirmation shows. Called after the typing
    /// checks in `handle`, so a reply or a search keeps its letters.
    func handleBulkKey(_ key: ShellKey) -> Bool {
        if bulkConfirm != nil {
            switch key {
            case .enter, .char("e"): confirmArchiveAll(); return true
            case .escape: cancelArchiveAll(); return true
            default: break
            }
        }
        guard let g = selectedHeldGroup else { return false }
        switch key {
        case .char("e"): beginArchiveAll(g.cat)
        case .char("h"): hideGroup(g.cat)
        default: return false
        }
        return true
    }

    private func selectedIDForBulk(_ id: String) { if selectedID != id { select(id) } }

    /// The toast and the status bar say the same; a finished notice closes itself after `bulkNoticeSeconds`.
    func showBulk(_ text: String, tone: HeldBulkNotice.Tone, canUndo: Bool) {
        let serial = (bulkNotice?.serial ?? 0) + 1
        bulkNotice = HeldBulkNotice(text: text, tone: tone, canUndo: canUndo, serial: serial)
        status = text + (canUndo ? " · Z to undo" : "")
        bulkNoticeTimer?.cancel()
        guard tone != .working else { return }
        let wait = bulkNoticeSeconds
        bulkNoticeTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self, self.bulkNotice?.serial == serial else { return }
            self.bulkNotice = nil
        }
    }
}
