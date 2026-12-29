// Synthetic events, reminders and parcels for Upcoming: the fixture shell, previews, tests and snapshots. Every title,
// place and list is invented. Times are relative to `MailFixtures.now` (Tuesday 1 December 2026, 10:30 in London):
// a crowded Friday (4 December, two clashes), an empty weekend, milestones later in December, a month boundary with an
// all-day trip and a weekly meeting that repeats into the new year.

import Foundation
import CounterphaseCore
import CounterphaseMail

public enum UpcomingFixtures {
    static var cal: Calendar { MailFixtures.clock.calendar }

    static func at(_ days: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        let day = cal.date(byAdding: .day, value: days, to: cal.startOfDay(for: MailFixtures.now))!
        return cal.date(bySettingHour: hour, minute: minute, second: 0, of: day)!
    }

    static func day(_ days: Int) -> Date { cal.date(byAdding: .day, value: days, to: cal.startOfDay(for: MailFixtures.now))! }

    static func event(_ id: String, _ title: String, _ d: Int, _ h: Int, _ m: Int = 0, minutes: Int = 60, place: String = "",
                      calendar: String = "Work", colour: String = "#5B9CF0", url: URL? = nil) -> EventRecord {
        let start = at(d, h, m)
        return EventRecord(id: id, title: title, start: start, end: start.addingTimeInterval(Double(minutes) * 60), location: place,
                           calendar: calendar, colour: colour, url: url)
    }

    static func allDay(_ id: String, _ title: String, _ d: Int, days: Int = 1, calendar: String = "Home", colour: String = "#3FB27F") -> EventRecord {
        EventRecord(id: id, title: title, start: day(d), end: day(d + days), allDay: true, calendar: calendar, colour: colour)
    }

    static let home = "#3FB27F", family = "#E9A03B"

    public static let events: [EventRecord] = {
        var list: [EventRecord] = [
            // Today, Tuesday 1 December: the stand-up has ended (no past); the rest is ahead.
            event("E-STANDUP", "Stand-up", 0, 9, minutes: 15),
            event("E-DESIGN", "Design review", 0, 11, place: "Room 4.2, North Building"),
            event("E-LUNCH", "Lunch with Noor", 0, 12, 30, place: "Riverside Café, 12 Teacup Comet Street", calendar: "Home", colour: home),
            event("E-BUILDER", "Call with the builder", 0, 15, 30, minutes: 30, calendar: "Home", colour: home,
                  url: URL(string: "https://meet.example.com/builder")),
            allDay("E-BINS", "Bin day", 0),
            // Wednesday and Thursday
            event("E-BUDGET", "Budget check-in", 1, 10, minutes: 45),
            event("E-YOGA", "Yoga", 1, 18, 30, calendar: "Home", colour: home),
            event("E-ROADMAP", "Roadmap workshop", 2, 9, 30, minutes: 150, place: "Studio B"),
            event("E-PARENTS", "Parents' evening", 2, 18, calendar: "Family", colour: family),
            // Friday 4 December: crowded, with two clashes (09:30 call inside planning; 1:1 inside the workshop).
            event("E-GYM", "Gym", 3, 7, 30, calendar: "Home", colour: home),
            event("E-PLANNING", "Sprint planning", 3, 9, minutes: 60),
            event("E-SUPPLIER", "Supplier call", 3, 9, 30, minutes: 45, url: URL(string: "https://meet.example.com/supplier")),
            event("E-INTERVIEW", "Interview: product designer", 3, 11, minutes: 60, place: "Room 2.1"),
            event("E-TEAMLUNCH", "Team lunch", 3, 12, 30, minutes: 75, place: "The Green Kitchen"),
            event("E-WORKSHOP", "Accessibility workshop", 3, 14, minutes: 90),
            event("E-ONEONE", "1:1 with Sam", 3, 15, minutes: 30),
            event("E-DRINKS", "Leaving drinks", 3, 17, 30, minutes: 90, place: "The Lamplighter"),
            event("E-THEATRE", "Theatre: The Glass Garden", 3, 19, 30, minutes: 150, calendar: "Home", colour: home),
            allDay("E-PAYDAY", "Payday", 3, calendar: "Money", colour: "#C9A26B"),
            // Saturday and Sunday are empty.
            // Later in December: one milestone a week.
            allDay("E-PARTY", "Office party", 9, calendar: "Work", colour: "#5B9CF0"),
            event("E-DENTAL", "Dentist", 10, 8, 30, minutes: 30, calendar: "Health", colour: "#EF6F5E"),
            allDay("E-LAUNCH", "Launch", 17, calendar: "Work", colour: "#5B9CF0"),
            event("E-CAROLS", "Carol concert", 20, 19, calendar: "Family", colour: family),
            allDay("E-XMASEVE", "Christmas Eve", 23, calendar: "Holidays", colour: "#EF6F5E"),
            allDay("E-XMAS", "Christmas Day", 24, calendar: "Holidays", colour: "#EF6F5E"),
            event("E-NYE", "New Year's Eve dinner", 30, 19, 30, minutes: 240, place: "Aunt Rosa's", calendar: "Family", colour: family),
            // The new year: a bank holiday, a three-day trip across a weekend, February's milestone.
            allDay("E-NYD", "New Year's Day", 31, calendar: "Holidays", colour: "#EF6F5E"),
            allDay("E-SKI", "Ski trip", 38, days: 3, calendar: "Family", colour: family),
            allDay("E-VALENTINE", "Anniversary", 74, calendar: "Family", colour: family),
            event("E-TAX", "Tax return review", 58, 10, minutes: 60, calendar: "Money", colour: "#C9A26B"),
        ]
        // A weekly meeting: each occurrence has the same identifier and its own start, as EventKit returns them.
        for week in 0..<12 { list.append(event("E-SYNC", "Team sync", 6 + 7 * week, 10, minutes: 30)) }
        return list
    }()

    /// The Reminders fixtures plus three lists that look like collections (large, undated, quiet) and one that does
    /// not (a recent addition). "See the northern lights" is a dated item in a reference list.
    public static let reminderRecords: [ReminderRecord] = {
        // The birthday present moves from Saturday to the crowded Friday, so the weekend stays empty.
        var list = ReminderFixtures.records.map { r -> ReminderRecord in
            var r = r
            if r.id == "R-PRESENT" { r.due = at(3, 12) }
            return r
        }
        func add(_ prefix: String, _ name: String, _ titles: [String], created: Int, dated: [Int: Int] = [:]) {
            for (n, t) in titles.enumerated() {
                let due = dated[n].map { at($0, 0) }
                list.append(ReminderRecord(id: "\(prefix)-\(n)", title: t, list: name, due: due, created: at(created - n, 9)))
            }
        }
        add("R-BUCKET", "Bucket List", ["See the northern lights", "Learn to sail", "Walk the coast path", "Visit Kyoto in spring",
                                        "Swim in a lake at dawn", "Run a half marathon", "Sleep under the stars", "Learn the cello",
                                        "Ride the night train", "Build a bookshelf"], created: -200, dated: [0: 17])
        add("R-HIKES", "Hikes", ["Ridge loop from the village", "Waterfall trail", "Old quarry path", "Three peaks day",
                                 "Forest circuit", "Lighthouse walk", "Moorland crossing", "River source"], created: -150)
        add("R-FILMS", "Films to watch", ["The Long Winter", "Paper Boats", "A Quiet Harbour", "Northern Line", "The Orchard",
                                          "Blue Hour", "Salt and Stone", "The Last Ferry", "Glasshouse"], created: -90)
        add("R-IDEAS", "Ideas", ["Herb box for the balcony", "Shelf above the desk", "Photo wall", "Label the cables", "Seed swap",
                                 "Repaint the gate", "Spice rack", "Bike rack", "Window seat"], created: -2)
        return list + completedRecords
    }()

    /// Ticked off recently (Show completed): one this morning on today, one overdue cleared today (under "Still due"),
    /// one undated done today, one Thursday item done early, and older ones only in the Completed section. The last is
    /// past the 14-day window and never read.
    public static let completedRecords: [ReminderRecord] = {
        func done(_ id: String, _ title: String, _ list: String, due: Date?, at doneAt: Date) -> ReminderRecord {
            ReminderRecord(id: id, title: title, list: list, due: due, created: doneAt.addingTimeInterval(-5 * 86400),
                           completed: true, completedAt: doneAt)
        }
        return [
            done("R-DONE-CLEANING", "Pick up the dry cleaning", "Home", due: at(0, 9), at: at(0, 9, 20)),
            done("R-DONE-PARKING", "Pay the parking fine", "Admin", due: at(-2, 17), at: at(0, 8, 5)),
            done("R-DONE-TEXT", "Text Noor about lunch", "Family", due: nil, at: at(0, 7, 45)),
            done("R-DONE-TICKETS", "Book the train tickets", "Family", due: at(2, 0), at: at(0, 10)),
            done("R-DONE-RECYCLING", "Put out the recycling", "Home", due: at(-1, 0), at: at(-1, 19)),
            done("R-DONE-FORM", "Return the school form", "Family", due: at(-4, 9), at: at(-5, 20)),
            done("R-DONE-FILTER", "Change the water filter", "Home", due: nil, at: at(-9, 11)),
            done("R-DONE-GYM", "Renew the gym card", "Health", due: nil, at: at(-20, 9)),
        ]
    }()

    /// Parcels on their expected days: one on the crowded Friday, one late (still due), one next week.
    public static let parcels: [Tracker] = {
        func iso(_ d: Int) -> String {
            let c = cal.dateComponents([.year, .month, .day], from: day(d))
            return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
        }
        let now = Timestamp(MailFixtures.now.timeIntervalSince1970)
        return [
            Tracker(key: "T-BOOTS", merchant: "Trail Outfitters", carrier: "Parcel Express", status: "Shipped", rank: 3, kind: "delivery",
                    order: "TO-1001", eta: iso(3), msgId: 9001, ts: now - 86400, item: "Walking boots"),
            Tracker(key: "T-LAMP", merchant: "Home Goods", carrier: "Swift Couriers", status: "Shipped", rank: 3, kind: "delivery",
                    order: "HG-2002", eta: iso(-1), msgId: 9002, ts: now - 5 * 86400, late: true, item: "Desk lamp"),
            Tracker(key: "T-BOOKS", merchant: "Corner Bookshop", carrier: "Royal Post", status: "Ordered", rank: 2, kind: "delivery",
                    order: "CB-3003", eta: iso(8), msgId: 9003, ts: now - 86400),
        ]
    }()

    /// A leave-by line under today's lunch: 45 minutes by car, 55 by public transport (leave by 11:45).
    public static var travel: [String: EventTravel] {
        guard let lunch = events.first(where: { $0.id == "E-LUNCH" }) else { return [:] }
        return [UpcomingBuckets.briefID(lunch): EventTravel(estimates: [TravelEstimate(mode: .driving, seconds: 45 * 60),
                                                                        TravelEstimate(mode: .transit, seconds: 55 * 60)])]
    }
}

extension UpcomingModel {
    /// Upcoming over the fixtures: events through `EventsSource` (the real range read, over memory), the given
    /// reminders, fixture parcels and travel.
    public static func fixtures(reminders: RemindersViewModel = .fixtures(records: UpcomingFixtures.reminderRecords),
                                roles: any ListRoleStore = MemoryListRoles(), events: [EventRecord] = UpcomingFixtures.events,
                                calendarPermission: EventKitPermission = .granted) -> UpcomingModel {
        let clock = MailFixtures.clock
        let model = UpcomingModel(reminders: reminders, roles: roles, calendar: clock.calendar, now: { MailFixtures.now }, openURL: { _ in })
        let source = EventsSource(store: InMemoryEventStore(events, permission: calendarPermission), timeZone: clock.calendar.timeZone,
                                  clock: { MailFixtures.now })
        model.loadEvents = { from, to in try await source.range(from: from, to: to) }
        model.parcels = { UpcomingFixtures.parcels }
        model.travel = { UpcomingFixtures.travel }
        return model
    }
}
