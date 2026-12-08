// T: "Tell Counterphase…" for the selected or open mail (Mail tab, or a mail selected in the Brief). It only opens the
// box; nothing is saved until the card's Save. Focus reading keeps T for its timer; ⇧T stays Add task.

import Foundation
import CounterphaseCore
import CounterphaseModels

extension ShellModel {
    /// Returns true when the key was used. Typing in a field, choosing Later, tuning and the scope chips keep their keys.
    func handleTeachKey(_ key: ShellKey) -> Bool {
        guard key == .char("t"), let teach, teach.session == nil, !focus.isOpen else { return false }
        let item: MailItem?
        switch tab {
        case .mail where mail.searchFocused || mail.editorFocused || mail.choosingLater || mail.feedbackPrompt != nil: return false
        case .mail: item = mail.current
        case .brief where brief.choosingLater || brief.tuningID != nil: return false
        case .brief:
            if case .mail(let m)? = brief.selected { item = m } else { item = nil }
        default: item = nil
        }
        guard let item else { return false }
        teach.begin(item)
        return true
    }
}

extension CounterphaseRuntime {
    /// The teaching model on the assistant model's route (built when needed, so a route changed in Settings applies at
    /// once). Saving reloads the screens.
    func configureTeaching() {
        let store = store, deps = deps
        let model = TeachModel(data: data,
                               proposer: LiveTeachProposer(model: { (try? deps.summaries(store)) ?? nil }, database: store.db, now: deps.now),
                               now: deps.now)
        model.changed = { [weak self] in await self?.reload() }
        model.notice = { [weak self] line in self?.shell.mail.status = line }
        model.lookup = { [weak self] id in
            self?.shell.mail.items.first { $0.id == id } ?? self?.shell.mail.searchResults.first { $0.id == id }
        }
        shell.teach = model
    }
}
