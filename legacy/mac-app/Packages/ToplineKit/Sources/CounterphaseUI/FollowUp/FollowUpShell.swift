// Track (W) on the shell: one FollowUpCenter for Mail, the Brief and Agenda. Archive and its Undo go through Mail's own
// guarded path; opening a tracker goes through `openMail(id:)`, the opener every other surface uses.

import Foundation
import CounterphaseCore

extension ShellModel {
    func wireFollowUps() {
        let center = followUps
        center.calendar = mail.clock.calendar
        mail.followUps = center
        brief.followUps = center
        center.archive = { [weak mail] item in
            guard let mail, MailPresentation.archiveRefusal(item) == nil else { return false }
            mail.perform(.archive, on: item)
            return true
        }
        center.undoArchive = { [weak mail] in mail?.undo() }
        center.context = { [weak mail] item in
            FollowUpContext.of(item, items: mail?.storeItems ?? [], roots: mail?.conversations ?? [:])
        }
        center.openMail = { [weak self] f, chase in self?.openFollowUp(f, chase: chase) }
        center.changed = { [weak upcoming] in upcoming?.followUpsChanged() }
        upcoming.followUps = { [weak center] in center?.trackers ?? [] }
        upcoming.openFollowUp = { [weak self] f in self?.openFollowUp(f, chase: nil) }
        upcoming.finishFollowUp = { [weak center] f in center?.done(f) }
        upcoming.followUpForReminder = { [weak center] id in center?.tracker(reminderID: id) }
        mail.onTrackedSend = { [weak self] item, account, subject, to, mid in
            self?.trackSent(item: item, account: account, subject: subject, to: to, mid: mid)
        }
    }

    /// Opens a tracker's mail in Mail; with a chase, opens a reply with it in grey (never sent for you).
    func openFollowUp(_ f: MailFollowUp, chase: String?) {
        let id = resolveFollowUpMail(f) ?? mail.storeItems.first(where: { $0.account == f.account && $0.mid == f.msgID })?.id
        guard let id else {
            select(.mail)
            mail.status = "That mail is no longer on this Mac"
            return
        }
        openMail(id: id) { [weak self] item in
            if let chase { self?.mail.startChase(item, text: chase) }
        }
    }

    /// The composer's "If no reply, track (+2d)", once the mail has left. A reply waits in its conversation; a new
    /// message waits on the Message-ID it was sent with, which the reply's References carry.
    func trackSent(item: MailItem?, account: String, subject: String, to: [String], mid: String?) {
        let first = to.first?.lowercased() ?? ""
        let name: String
        if let item, !item.mine, item.addr.lowercased() == first { name = item.from }
        else if let known = mail.storeItems.first(where: { !$0.mine && $0.addr.lowercased() == first }) { name = known.from }
        else { name = FollowUpContext.nameFromAddress(first) }
        if let item {
            let root = mail.conversations[item.id].flatMap { $0.isEmpty ? nil : $0 } ?? item.mid
            followUps.trackSent(account: account, mid: item.mid, root: root, mailID: item.id > 0 ? item.id : nil, subject: item.subject,
                                to: name, addr: first, sentAt: Date())
        } else if let mid, !mid.isEmpty {
            followUps.trackSent(account: account, mid: mid, root: mid, mailID: nil, subject: subject, to: name, addr: first, sentAt: Date())
        }
    }
}
