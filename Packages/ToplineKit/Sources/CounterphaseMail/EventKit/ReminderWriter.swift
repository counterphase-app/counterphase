// R2-B: the "Remind me" smart action. Adds one reminder to the default list, only on the reader's click. The title
// is the mail's topic or subject; nothing else from the mail is written. Served by R2-A's EventKitReminderWriter.

import Foundation

public protocol ReminderAdding: Sendable {
    /// Adds a reminder due on `due` (all day). Returns false when Reminders access is not granted.
    func addReminder(title: String, due: Date) async throws -> Bool
}

extension EventKitReminderWriter: ReminderAdding {
    /// An all-day reminder (due at 09:00 local with an alert then) in the default list.
    public func addReminder(title: String, due: Date) async throws -> Bool {
        let nine = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: due) ?? due
        do {
            _ = try await addReminder(title: String(title.prefix(120)), notes: "", due: nine, alarmMinutesBefore: 0, listID: nil)
            return true
        } catch RemindersError.notGranted {
            return false
        }
    }
}
