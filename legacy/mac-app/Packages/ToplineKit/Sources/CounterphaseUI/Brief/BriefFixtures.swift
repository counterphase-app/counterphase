// Synthetic inputs for the Brief until the store (M2), EventKit (M7) and settings (M9) are wired in.
// Every name, place and organisation is invented; the clock is MailFixtures.now (1 December 2026, 10:30 London).

import Foundation
import CounterphaseCore

public enum BriefFixtures {
    static var nowStamp: Timestamp { Timestamp(MailFixtures.now.timeIntervalSince1970) }
    private static func at(_ minutesFromNow: Int) -> Timestamp { nowStamp + minutesFromNow * 60 }
    private static let hour = 60, day = 1440

    public static var calendar: Calendar { MailFixtures.clock.calendar }

    public static let events: [BriefEvent] = [
        BriefEvent(id: "ev-breakfast", title: "Team breakfast", start: at(-150), end: at(-90), calendar: "Work", color: "#5B9CF0"),
        BriefEvent(id: "ev-review", title: "Design review: winter release", start: at(-15), end: at(30), calendar: "Work",
                   url: "https://meet.example.com/design-review", color: "#5B9CF0"),
        BriefEvent(id: "ev-pickup", title: "School pickup", start: at(4 * hour + 45), end: at(5 * hour + 15), location: "Riverside Primary",
                   calendar: "Family", color: "#3FB27F"),
        BriefEvent(id: "ev-dinner", title: "Dinner with Daniel", start: at(9 * hour), end: at(11 * hour), calendar: "Family", color: "#3FB27F"),
        BriefEvent(id: "ev-holiday", title: "Office closed", start: at(-10 * hour), end: at(14 * hour), allDay: true),
    ]

    public static let reminders: [ReminderItem] = [
        ReminderItem(id: "rem-1", title: "Pay the window cleaner", list: "Home", due: at(-day), dueText: "Yesterday", matters: true,
                     rank: 0, why: "Overdue by a day", tier: .new),
        ReminderItem(id: "rem-2", title: "Book the boiler service", list: "Home", due: at(6 * hour), dueText: "Today 16:30",
                     note: "Before the cold snap", matters: true, rank: 1, tier: .new),
        ReminderItem(id: "rem-3", title: "Send the class trip form back", list: "Family", due: at(8 * hour), dueText: "Today 18:30",
                     matters: true, rank: 1, tier: .new),
        ReminderItem(id: "rem-4", title: "Renew the parking permit", list: "Home", due: at(9 * hour), dueText: "Today 19:30",
                     matters: true, rank: 1, tier: .new),
        // A routine shows only in the hour around its time.
        ReminderItem(id: "rem-5", title: "Take the vitamins", list: "Routines", due: at(10 * hour), dueText: "Today 20:30", repeats: true,
                     matters: true, rank: 1, tier: .new),
        ReminderItem(id: "rem-6", title: "Plan Christmas lunch", list: "Family", due: at(4 * day), dueText: "Saturday", matters: true,
                     rank: 2, tier: .recent),
        ReminderItem(id: "rem-7", title: "Clear out the garage", list: "Home", tier: .held),
        ReminderItem(id: "rem-8", title: "Try the new bakery", list: "Ideas", tier: .held),
        ReminderItem(id: "rem-9", title: "Read the gardening book", list: "Ideas", tier: .held),
        ReminderItem(id: "rem-10", title: "Call about the bike repair", list: "Home", later: at(3 * day), tier: .held),
    ]

    /// Delivery and receipt mail, matching the held-back mail in MailFixtures so one click opens it.
    public static let trackerMail: [TrackerMail] = [
        TrackerMail(id: 29, fromName: "Parcel Express", fromAddr: "news@parcelexpress.example.com",
                    subject: "Your parcel arrives tomorrow between 10:00 and 13:00",
                    snippet: "Your parcel from Home Goods is in transit with DPD. Order number 5521-0937. Expected delivery tomorrow.",
                    ts: nowStamp - 7 * 3600, category: "delivery"),
        TrackerMail(id: 30, fromName: "Home Goods", fromAddr: "news@homegoods.example.com", subject: "Your order has shipped",
                    snippet: "Order HG-20417 has been dispatched. Estimated delivery Friday 4 December.",
                    ts: nowStamp - (2 * 86400 + 4 * 3600), category: "delivery",
                    trackLink: "https://homegoods.example.com/track/HG-20417"),
        TrackerMail(id: 27, fromName: "Corner Bookshop", fromAddr: "news@cornerbookshop.example.com",
                    subject: "Receipt for your order #48213", snippet: "Thank you for your order. Royal Mail delivered it this morning.",
                    ts: nowStamp - (86400 + 6 * 3600), category: "receipt"),
    ]

    public static let settings = BriefSettings(clocks: [BriefWorldClock(name: "New York", timeZone: "America/New_York"),
                                                        BriefWorldClock(name: "Geneva", timeZone: "Europe/Zurich")])

    public static var inputs: BriefInputs {
        BriefInputs(mail: MailFixtures.items, reminders: reminders, calendar: .events(events), trackerMail: trackerMail)
    }

    @MainActor
    public static func model(mailActions: any MailActions = PreviewMailActions(),
                             reminderActions: any ReminderCompletion = PreviewReminderCompletion(),
                             feedback: any BriefFeedback = PreviewBriefFeedback(),
                             inputs: BriefInputs = BriefFixtures.inputs, settings: BriefSettings = BriefFixtures.settings) -> BriefModel {
        BriefModel(inputs: inputs, settings: settings, mailActions: mailActions, reminderActions: reminderActions, feedback: feedback,
                   calendar: calendar, now: { MailFixtures.now })
    }
}
