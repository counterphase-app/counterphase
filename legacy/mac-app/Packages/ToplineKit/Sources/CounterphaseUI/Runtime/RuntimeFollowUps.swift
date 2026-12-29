// Track (W) on the runtime: the store behind the shell's FollowUpCenter, Apple Reminders (or Todoist when it is the ⇧T
// app) for Something to do, the content-free write log, and the watcher after each reload, which closes a tracker on a
// real reply and lifts that reply with "The reply you were waiting for".

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

extension CounterphaseRuntime {
    func configureFollowUps() {
        let center = shell.followUps, store = store, deps = deps
        center.store = MailFollowUpStore(store.db)
        center.calendar = deps.calendar
        center.now = { deps.now() }
        // EventKit only in the real app: tests and previews never ask for Reminders access.
        if deps.liveMail != nil { center.reminders = EventKitReminderWriter() }
        // Track's to-do goes to Todoist only when it is the ⇧T app; otherwise one Apple reminder with an alert.
        center.prefersTodoist = { [weak self] in self?.shell.tasks?.followUpApp != nil }
        center.todoist = { [weak self] title, due, link in
            guard let tasks = self?.shell.tasks else { throw QuickAddWriteError.notAccepted("Todoist is not connected") }
            return try await tasks.addFollowUp(title: title, dueAt: due, link: link)
        }
        center.log = { action in
            try? store.appendWriteLog(WriteLogEntry(ts: Timestamp(deps.now().timeIntervalSince1970), account: "", folder: "",
                                                    uid: nil, action: action, result: "ok"))
        }
        shell.resolveFollowUpMail = { f in
            f.mailID ?? (try? store.message(mid: f.msgID, account: f.account.isEmpty ? nil : f.account))?.map(\.id)
        }
        center.reload()
    }

    /// After a reload's store read: the watcher, then the replies it closed lifted to Needs you.
    func watchFollowUps(_ items: [MailItem], owner: OwnerIdentity) async -> [MailItem] {
        let center = shell.followUps
        guard center.store != nil else { return items }
        await center.watch(own: Set(owner.addresses))
        return FollowUpReplies.tag(items, answered: center.answered)
    }
}

/// Mail's side of a closed tracker: the reply that closed it is lifted to Needs you with its why line.
public enum FollowUpReplies {
    public static func tag(_ items: [MailItem], answered: Set<String>) -> [MailItem] {
        guard !answered.isEmpty else { return items }
        return items.map { item in
            guard answered.contains(item.mid), item.inbox, !item.mine, !item.replied, item.later == nil else { return item }
            var m = item
            m.why = FollowUpText.replyNote
            m.lane = .needsYou
            m.matters = true
            return m
        }
    }
}
