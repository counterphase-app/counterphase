// The detail popover's wording (owner, 4 December 2026): repeat rules in plain English, when lines, priority, the
// people line with "+N more", notes tidying and which links in a note are clickable. Synthetic values only.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct ItemDetailTextTests {
    let cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        c.locale = Locale(identifier: "en_GB")
        return c
    }()

    func at(_ y: Int, _ mo: Int, _ d: Int, _ h: Int = 0, _ mi: Int = 0) -> Date {
        cal.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
    }

    // Fri 4 Dec 2026, 10:30.
    var now: Date { at(2026, 12, 4, 10, 30) }

    // MARK: Repeat rules

    @Test func dailyAndWeeklyRulesReadPlainly() {
        #expect(RepeatRule(.daily).text(calendar: cal) == "Every day")
        #expect(RepeatRule(.daily, interval: 3).text(calendar: cal) == "Every 3 days")
        #expect(RepeatRule(.weekly).text(calendar: cal) == "Every week")
        #expect(RepeatRule(.weekly, days: [.init(2), .init(3), .init(4), .init(5), .init(6)]).text(calendar: cal) == "Every weekday")
        #expect(RepeatRule(.weekly, days: [.init(7), .init(1)]).text(calendar: cal) == "Every weekend")
        // Monday first, Sunday last; no serial comma.
        #expect(RepeatRule(.weekly, days: [.init(1), .init(4), .init(2)]).text(calendar: cal) == "Every week on Mon, Wed and Sun")
        #expect(RepeatRule(.weekly, interval: 2, days: [.init(5)]).text(calendar: cal) == "Every 2 weeks on Thu")
        #expect(RepeatRule(.weekly, interval: 2, days: [.init(2), .init(3), .init(4), .init(5), .init(6)]).text(calendar: cal)
                == "Every 2 weeks on Mon, Tue, Wed, Thu and Fri", "every other weekday is not 'every weekday'")
    }

    @Test func monthlyAndYearlyRulesNameTheirDays() {
        #expect(RepeatRule(.monthly).text(calendar: cal) == "Every month")
        #expect(RepeatRule(.monthly, monthDays: [20, 5]).text(calendar: cal) == "Every month on the 5th and 20th")
        #expect(RepeatRule(.monthly, monthDays: [-1]).text(calendar: cal) == "Every month on the last day")
        #expect(RepeatRule(.monthly, days: [.init(2, week: 1)]).text(calendar: cal) == "Every month on the first Monday")
        #expect(RepeatRule(.monthly, interval: 3, days: [.init(6, week: -1)]).text(calendar: cal) == "Every 3 months on the last Friday")
        #expect(RepeatRule(.yearly).text(calendar: cal) == "Every year")
        #expect(RepeatRule(.yearly, interval: 2, months: [3]).text(calendar: cal) == "Every 2 years in March")
    }

    @Test func aRuleThatStopsSaysWhen() {
        #expect(RepeatRule(.daily, count: 5).text(calendar: cal) == "Every day, 5 times")
        #expect(RepeatRule(.weekly, count: 1).text(calendar: cal) == "Every week, once")
        #expect(RepeatRule(.monthly, until: at(2027, 3, 31)).text(calendar: cal) == "Every month, until 31 Mar 2027")
    }

    @Test func ordinals() {
        #expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31, 101, 111].map(RepeatRule.ordinal)
                == ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st", "101st", "111th"])
    }

    // MARK: When

    @Test func eventWhenLines() {
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 4, 9), end: at(2026, 12, 4, 10), allDay: false, now: now, calendar: cal)
                == "Today · 09:00–10:00")
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 5, 14), end: at(2026, 12, 5, 15, 30), allDay: false, now: now, calendar: cal)
                == "Tomorrow · 14:00–15:30")
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 9, 8), end: at(2026, 12, 9, 8), allDay: false, now: now, calendar: cal)
                == "Wed 9 Dec · 08:00", "no end shown for a zero-length event")
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 11, 22), end: at(2026, 12, 12, 0), allDay: false, now: now, calendar: cal)
                == "Fri 11 Dec · 22:00–00:00", "ending at midnight stays one day")
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 11, 22), end: at(2026, 12, 12, 1), allDay: false, now: now, calendar: cal)
                == "Fri 11 Dec 22:00 – Sat 12 Dec 01:00")
        #expect(ItemDetailText.eventWhen(start: at(2027, 1, 8, 9), end: at(2027, 1, 8, 10), allDay: false, now: now, calendar: cal)
                == "Fri 8 Jan 2027 · 09:00–10:00")
    }

    @Test func allDayEventsUseTheirLastDayNotTheExclusiveEnd() {
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 4), end: at(2026, 12, 5), allDay: true, now: now, calendar: cal)
                == "Today · All day")
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 11), end: at(2026, 12, 14), allDay: true, now: now, calendar: cal)
                == "Fri 11 – Sun 13 Dec · All day")
        #expect(ItemDetailText.eventWhen(start: at(2026, 12, 30), end: at(2027, 1, 3), allDay: true, now: now, calendar: cal)
                == "Wed 30 Dec – Sat 2 Jan 2027 · All day")
    }

    @Test func reminderDueLines() {
        #expect(ItemDetailText.reminderDue(at(2026, 12, 4, 18), hasTime: true, now: now, calendar: cal) == "Today, 18:00")
        #expect(ItemDetailText.reminderDue(at(2026, 12, 3), hasTime: false, now: now, calendar: cal) == "Yesterday")
        #expect(ItemDetailText.reminderDue(at(2026, 12, 15), hasTime: false, now: now, calendar: cal) == "Tue 15 Dec")
    }

    @Test func priorityWordsFollowEventKitsScale() {
        #expect(ItemDetailText.priority(0) == nil)
        #expect(ItemDetailText.priority(1) == "High")
        #expect(ItemDetailText.priority(5) == "Medium")
        #expect(ItemDetailText.priority(9) == "Low")
    }

    // MARK: People

    @Test func peopleAreCutToAShortListWithMore() {
        let names = ["Ana Lima", "Ben Ortiz", "Cleo Park", "Dev Rao", "Eli Shaw", "Fay Tan", "Gus Vale"]
        #expect(ItemDetailText.peopleText(names) == "Ana Lima, Ben Ortiz, Cleo Park, Dev Rao, +3 more")
        #expect(ItemDetailText.people(names, cap: 4).more == 3)
        #expect(ItemDetailText.peopleText(Array(names.prefix(3))) == "Ana Lima, Ben Ortiz, Cleo Park")
        #expect(ItemDetailText.peopleText(Array(names.prefix(5))) == "Ana Lima, Ben Ortiz, Cleo Park, Dev Rao, Eli Shaw",
                "'+1 more' would hide a name it could show")
        #expect(ItemDetailText.peopleText(["Ana Lima", " ", "ana lima", "Ben Ortiz"]) == "Ana Lima, Ben Ortiz", "blanks and repeats go")
        #expect(ItemDetailText.peopleText([]) == "")
    }

    // MARK: Notes

    @Test func notesAreTrimmedAndLongGapsClosed() {
        #expect(ItemDetailText.cleanNotes("\n\n  Bring the plans\n\n\n\n\nand the keys  \n\n") == "Bring the plans\n\nand the keys")
        #expect(ItemDetailText.cleanNotes("   \n  ") == "")
    }

    @Test func onlyAllowedLinksInNotesAreClickable() {
        let text = "Agenda at https://docs.example.com/plan?id=7, mail ana@example.com or see file:///etc/hosts and ftp://old.example.org"
        let found = NoteLinks.links(in: text).map(\.url.absoluteString)
        #expect(found.contains("https://docs.example.com/plan?id=7"))
        #expect(found.contains("mailto:ana@example.com"))
        #expect(!found.contains { $0.hasPrefix("file:") || $0.hasPrefix("ftp:") }, "only links the app may open")
        let attributed = NoteLinks.attributed(text)
        let links = attributed.runs.compactMap(\.link)
        #expect(links.count == found.count)
        #expect(String(attributed.characters) == text, "the text itself is unchanged")
        #expect(NoteLinks.links(in: "No links here.").isEmpty)
        #expect(NoteLinks.links(in: "").isEmpty)
    }

    @Test func aBareDomainBecomesAWebLink() {
        let found = NoteLinks.links(in: "Tickets at www.example.org tonight").map(\.url)
        #expect(found.count == 1)
        #expect(["http", "https"].contains(found.first?.scheme ?? ""))
    }
}
