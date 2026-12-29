// ⇧T: "Add to Todoist / Things" for the tab's selected item, the same item Summarise and Hand to agent use. It only
// opens the preview; the preview's ⌘↩ adds. Focus reading keeps T for its timer (its pill row has the verb).

import Foundation

extension ShellModel {
    /// Returns true when the key was used. Typing in a field, choosing Later and tuning keep their keys.
    func handleTaskKey(_ key: ShellKey) -> Bool {
        guard key == .char("T"), let tasks, tasks.adding == nil, !focus.isOpen else { return false }
        switch tab {
        case .mail where mail.searchFocused || mail.editorFocused || mail.choosingLater || mail.feedbackPrompt != nil: return false
        case .brief where brief.choosingLater || brief.tuningID != nil: return false
        case .reminders where reminders.choosingLater: return false
        default: break
        }
        guard let subject = knowledgeSubject() else { return false }
        guard tasks.addLabel != nil else {
            openSettings?(.tasks)
            return true
        }
        tasks.beginAdd(subject)
        return true
    }
}
