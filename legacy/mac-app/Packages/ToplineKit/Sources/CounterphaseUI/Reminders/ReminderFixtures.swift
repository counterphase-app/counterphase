// Synthetic reminders for the fixture app, previews, tests and screenshots. Every title, name and note is
// invented. Times are relative to `MailFixtures.now` (Tuesday 1 December 2026, 10:30 in London).

import Foundation
import CounterphaseCore
import CounterphaseMail

public enum ReminderFixtures {
    static func at(_ days: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        let c = MailFixtures.clock.calendar
        let day = c.date(byAdding: .day, value: days, to: c.startOfDay(for: MailFixtures.now))!
        return c.date(bySettingHour: hour, minute: minute, second: 0, of: day)!
    }

    public static let records: [ReminderRecord] = [
        // Due now: overdue, today, a routine around its time
        ReminderRecord(id: "R-INSURANCE", title: "Renew the car insurance", list: "Home", due: at(-1, 17), created: at(-12, 9),
                       notes: "Quote from the broker is in the blue folder; compare it with last year's before paying."),
        ReminderRecord(id: "R-PLUMBER", title: "Call the plumber about the boiler", list: "Home", due: at(0, 12), created: at(-2, 19)),
        ReminderRecord(id: "R-SLIDES", title: "Send the workshop slides to Priya", list: "Work", due: at(0, 16), created: at(-5, 11),
                       notes: "The version with the new timeline, as a PDF."),
        ReminderRecord(id: "R-PLANTS", title: "Water the plants", list: "Home", due: at(0, 8), created: at(-60, 8), repeats: true),
        // This week
        ReminderRecord(id: "R-DENTIST", title: "Book the dentist check-up", list: "Health", due: at(2, 9), created: at(-20, 9)),
        ReminderRecord(id: "R-WINDOWS", title: "Pay the window cleaner", list: "Home", due: at(3, 10), created: at(-9, 18)),
        ReminderRecord(id: "R-PRESENT", title: "Order a birthday present for Sam", list: "Family", due: at(4, 12), created: at(-6, 21)),
        // Earlier: long overdue, high priority or just added
        ReminderRecord(id: "R-PENSION", title: "Sort out the pension paperwork", list: "Admin", due: at(-24, 9), created: at(-40, 9)),
        ReminderRecord(id: "R-LEASE", title: "Read the lease renewal", list: "Admin", created: at(-15, 9), priority: 1),
        ReminderRecord(id: "R-BAKERY", title: "Try the new bakery on Elm Street", list: "Someday", created: at(-1, 20)),
        // Held back
        ReminderRecord(id: "R-OIL", title: "Olive oil", list: "Shopping", created: at(-8, 9)),
        ReminderRecord(id: "R-BATTERIES", title: "AA batteries", list: "Shopping", created: at(-11, 9)),
        ReminderRecord(id: "R-COFFEE", title: "Coffee beans", list: "Shopping", created: at(-7, 9)),
        ReminderRecord(id: "R-KNIVES", title: "Learn to sharpen knives", list: "Someday", created: at(-90, 9)),
        ReminderRecord(id: "R-PORTO", title: "Plan a weekend in Porto", list: "Someday", created: at(-45, 9)),
        // Moved to tomorrow with Later (its due date in Reminders)
        ReminderRecord(id: "R-LIBRARY", title: "Return the library books", list: "Home", due: at(1, 18), created: at(-14, 9)),
    ]
}
