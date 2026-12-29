// Task apps, pure parts: the task prompt's answer (title, due day, note), Todoist v1 request building and response
// decoding, Things URL building and the Today AppleScript's answer. Synthetic tasks only.

import Foundation
import Testing
@testable import CounterphaseCore

private let gmt: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "Europe/London")!
    return c
}()
private let today = TaskDay(year: 2026, month: 12, day: 2)!

private func item(_ title: String, text: String = "") -> TaskSourceItem {
    TaskSourceItem(kind: "mail", title: title, from: "Sam Example", date: Date(timeIntervalSince1970: 1_796_000_000), text: text)
}

@Suite struct TaskDayTests {
    @Test func isoRoundTripAndValidation() {
        #expect(TaskDay(iso: "2026-12-02") == today)
        #expect(today.iso == "2026-12-02")
        #expect(TaskDay(iso: "2026-02-30") == nil)
        #expect(TaskDay(iso: "2026-12-2") == nil)
        #expect(TaskDay(iso: "next friday") == nil)
        #expect(TaskDay(prefixOf: "2026-12-04T14:00:00Z") == TaskDay(year: 2026, month: 12, day: 4))
        #expect(today.days(to: TaskDay(iso: "2027-01-01")!) == 30)
        #expect(today.adding(days: -2).iso == "2026-11-30")
    }
}

@Suite struct TaskPromptTests {
    @Test func promptCarriesPlainStyleAndToday() {
        #expect(TaskPrompt.system.contains(PlainStyle.rules))
        let u = TaskPrompt.user(item("Invoice 42", text: "Please pay by Friday."), today: today, calendar: gmt)
        #expect(u.hasPrefix("Today is Wednesday 2 December 2026 (2026-12-02).\nKind: mail\nFrom: Sam Example\nTitle: Invoice 42\n"))
        #expect(u.hasSuffix("\n\nPlease pay by Friday."))
    }

    @Test func readsTitleDueAndNote() {
        let p = TaskPrompt.parse(#"{"title": "Pay the plumber's invoice.", "due": "2026-12-04", "note": "£120, ref INV-42 https://pay.example.test/x"}"#,
                                 item: item("Invoice 42", text: "Please pay by Friday."), today: today)
        #expect(p == TaskProposal(title: "Pay the plumber's invoice", due: TaskDay(iso: "2026-12-04"), note: "£120, ref INV-42"))
    }

    @Test func fencedJSONIsRead() {
        let p = TaskPrompt.parse("```json\n{\"title\":\"Send Sam the slides\",\"due\":\"\",\"note\":\"\"}\n```", item: item("Slides"), today: today)
        #expect(p?.title == "Send Sam the slides")
        #expect(p?.due == nil)
    }

    @Test func dueDroppedWhenTheItemNamesNoDate() {
        // The model invented a day for an item that mentions none: no due day.
        let p = TaskPrompt.parse(#"{"title":"Read the report","due":"2026-12-05","note":""}"#,
                                 item: item("The quarterly report", text: "Attached is the report."), today: today)
        #expect(p?.title == "Read the report")
        #expect(p?.due == nil)
    }

    @Test func dueDroppedWhenUnreadableOrFarOff() {
        let i = item("Renewal", text: "Renew before 12 December.")
        #expect(TaskPrompt.parse(#"{"title":"Renew","due":"12/12/2026","note":""}"#, item: i, today: today)?.due == nil)
        #expect(TaskPrompt.parse(#"{"title":"Renew","due":"2031-12-12","note":""}"#, item: i, today: today)?.due == nil)
        #expect(TaskPrompt.parse(#"{"title":"Renew","due":"2026-12-12","note":""}"#, item: i, today: today)?.due == TaskDay(iso: "2026-12-12"))
    }

    @Test func unreadableAnswersAreNil() {
        #expect(TaskPrompt.parse("Sure! Here is your task.", item: item("X"), today: today) == nil)
        #expect(TaskPrompt.parse(#"{"title":"   ","due":"","note":""}"#, item: item("X"), today: today) == nil)
        #expect(TaskPrompt.parse(#"{"due":"2026-12-04"}"#, item: item("X"), today: today) == nil)
    }

    @Test func titleIsOneShortLine() {
        let long = String(repeating: "word ", count: 60)
        let p = TaskPrompt.parse(#"{"title":"Re: Fwd: \#(long)","due":"","note":"line one\nline two"}"#, item: item("X"), today: today)
        #expect(p!.title.count <= TaskPrompt.titleChars + 1)
        #expect(!p!.title.contains("\n"))
        #expect(!p!.title.lowercased().hasPrefix("re:"))
        #expect(p!.note == "line one line two")
    }

    @Test func fallbackUsesTheSubject() {
        #expect(TaskPrompt.fallback(item("RE: Fwd: Dentist appointment.")).title == "Dentist appointment")
        #expect(TaskPrompt.fallback(item("   ")).title == "Follow up")
    }

    @Test func dateMentions() {
        #expect(TaskPrompt.mentionsDate("Please reply by Friday"))
        #expect(TaskPrompt.mentionsDate("Deadline: 04/12"))
        #expect(TaskPrompt.mentionsDate("avant le 12 décembre"))
        #expect(TaskPrompt.mentionsDate("on the 3rd"))
        #expect(!TaskPrompt.mentionsDate("Thanks for the slides, they look great."))
    }
}

@Suite struct TodoistAPITests {
    let token = "synthetic-token-123"

    @Test func dueRequestFiltersTodayOrOverdue() {
        let r = TodoistAPI.dueRequest(token: token)
        #expect(r.url?.absoluteString == "https://api.todoist.com/api/v1/tasks/filter?query=today%20%7C%20overdue&limit=200")
        #expect(r.httpMethod == "GET")
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic-token-123")
        #expect(r.url?.absoluteString.contains(token) == false)      // never in the URL
        let next = TodoistAPI.dueRequest(token: token, cursor: "abc+/=")
        #expect(next.url?.absoluteString.hasSuffix("&cursor=abc%2B%2F%3D") == true)
    }

    @Test func createRequestBody() throws {
        let draft = TaskDraft(app: .todoist, title: "  Pay the invoice\n", due: TaskDay(iso: "2026-12-04"), note: "£120",
                              projectID: "6Jf8VQXxpwv56VQ7", link: URL(string: "message://%3Cabc@example.test%3E"))
        let r = try TodoistAPI.createRequest(draft, token: token)
        #expect(r.url?.absoluteString == "https://api.todoist.com/api/v1/tasks")
        #expect(r.httpMethod == "POST")
        #expect(r.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let body = String(decoding: r.httpBody!, as: UTF8.self)
        #expect(body == #"{"content":"Pay the invoice","description":"£120\nmessage://%3Cabc@example.test%3E","due_date":"2026-12-04","project_id":"6Jf8VQXxpwv56VQ7"}"#)
    }

    @Test func createRequestOmitsEmptyFields() throws {
        let r = try TodoistAPI.createRequest(TaskDraft(app: .todoist, title: "Call the garage", projectID: ""), token: token)
        #expect(String(decoding: r.httpBody!, as: UTF8.self) == #"{"content":"Call the garage"}"#)
    }

    @Test func closeRequestChecksTheID() {
        #expect(TodoistAPI.closeRequest(id: "6X7rM8997g3RQmvh", token: token)?.url?.absoluteString
                == "https://api.todoist.com/api/v1/tasks/6X7rM8997g3RQmvh/close")
        #expect(TodoistAPI.closeRequest(id: "6X7rM8997g3RQmvh", token: token)?.httpMethod == "POST")
        #expect(TodoistAPI.closeRequest(id: "../projects", token: token) == nil)
        #expect(TodoistAPI.closeRequest(id: "", token: token) == nil)
    }

    static let tasksPage = Data("""
        {"results": [
          {"id": "6X7rM8997g3RQmvh", "content": "Renew the parking permit", "description": "", "project_id": "6Jf8VQXxpwv56VQ7",
           "priority": 1, "checked": false, "labels": [], "due": {"date": "2026-11-30", "string": "30 Nov", "lang": "en", "is_recurring": false}},
          {"id": "6X7rfFVPjhvv84XG", "content": "Water the plants", "project_id": "6Jf8VQXxpwv56VQ8",
           "due": {"date": "2026-12-02T14:00:00", "string": "today at 2pm", "lang": "en", "is_recurring": true}},
          {"id": "6X7rfEVP8hvv25ZQ", "content": "Team call", "project_id": "6Jf8VQXxpwv56VQ8",
           "due": {"date": "2026-12-02T09:30:00Z", "string": "today 9:30", "lang": "en", "is_recurring": false, "timezone": "Europe/London"}},
          {"id": "6X7rfEVP8hvv25ZR", "content": "Unknown project", "project_id": null, "due": null}
        ], "next_cursor": "cursor-2"}
        """.utf8)

    @Test func decodesTasksAndMapsThem() throws {
        let page = try TodoistAPI.decodePage(Self.tasksPage, as: TodoistAPI.Task.self)
        #expect(page.results.count == 4)
        #expect(page.nextCursor == "cursor-2")
        let names = ["6Jf8VQXxpwv56VQ7": "Home", "6Jf8VQXxpwv56VQ8": "Inbox"]
        let tasks = page.results.map { TodoistAPI.dueTask($0, projects: names, calendar: gmt) }
        #expect(tasks[0] == DueTask(app: .todoist, remoteID: "6X7rM8997g3RQmvh", title: "Renew the parking permit", due: TaskDay(iso: "2026-11-30"),
                                    project: "Home"))
        #expect(tasks[1].time == "14:00")
        #expect(tasks[1].recurring)
        #expect(tasks[2].time == "09:30")          // UTC 09:30 is 09:30 in London in December
        #expect(tasks[2].due == today)
        #expect(tasks[3].due == nil)
        #expect(tasks[3].project == "")
    }

    @Test func decodesProjectsAndUser() throws {
        let data = Data(#"{"results":[{"id":"p1","name":"Inbox","inbox_project":true,"color":"grey"},{"id":"p2","name":"Home"}],"next_cursor":null}"#.utf8)
        let page = try TodoistAPI.decodePage(data, as: TodoistAPI.Project.self)
        #expect(page.results.map(\.name) == ["Inbox", "Home"])
        #expect(page.results[0].inboxProject == true)
        #expect(page.nextCursor == nil)
        let user = try JSONDecoder().decode(TodoistAPI.User.self, from: Data(#"{"id":"1","full_name":"Sam Example","email":"sam@example.test"}"#.utf8))
        #expect(user.fullName == "Sam Example")
    }

    @Test func links() {
        #expect(TodoistAPI.appURL(taskID: "6X7rM8997g3RQmvh")?.absoluteString == "todoist://task?id=6X7rM8997g3RQmvh")
        #expect(TodoistAPI.appURL(taskID: "a b") == nil)
        #expect(TodoistAPI.keychainAccount == "taskapp.todoist@https://api.todoist.com")
    }
}

@Suite struct ThingsURLTests {
    @Test func addPercentEncodesEverything() {
        let draft = TaskDraft(app: .things, title: "Pay Sam & Co: £120 + VAT?", due: TaskDay(iso: "2026-12-04"), note: "Ref 50%/a=b",
                              listName: "Home & Garden", link: URL(string: "https://shop.example.test/o?id=1&x=2"))
        let url = ThingsURL.add(draft)!.absoluteString
        #expect(url == "things:///add?title=Pay%20Sam%20%26%20Co%3A%20%C2%A3120%20%2B%20VAT%3F"
                + "&notes=Ref%2050%25%2Fa%3Db%0Ahttps%3A%2F%2Fshop.example.test%2Fo%3Fid%3D1%26x%3D2"
                + "&deadline=2026-12-04&list=Home%20%26%20Garden&reveal=false")
        #expect(!url.contains("+"))
    }

    @Test func addMinimalAndInvalid() {
        #expect(ThingsURL.add(TaskDraft(app: .things, title: "Call Mum"))?.absoluteString == "things:///add?title=Call%20Mum&reveal=false")
        #expect(ThingsURL.add(TaskDraft(app: .things, title: " \n ")) == nil)
    }

    @Test func showChecksTheID() {
        #expect(ThingsURL.show(id: "8FTwUEzc5MkdBLz6GKjBb1")?.absoluteString == "things:///show?id=8FTwUEzc5MkdBLz6GKjBb1")
        #expect(ThingsURL.show(id: "x\" & quit") == nil)
        #expect(ThingsScript.complete(id: "8FTwUEzc5MkdBLz6GKjBb1")?.contains("to do id \"8FTwUEzc5MkdBLz6GKjBb1\"") == true)
        #expect(ThingsScript.complete(id: "x\" to quit") == nil)
    }

    @Test func parsesTheTodayScript() {
        let us = "\u{1F}", rs = "\u{1E}"
        let text = "A1b2" + us + "Book the boiler service" + us + "2026-11-30" + us + "Home" + rs
            + "C3d4" + us + "Stretch" + us + "" + us + "" + rs
            + "bad id!" + us + "Ignored" + us + "" + us + "" + rs
            + "E5f6" + us + "Pay rent" + us + "2026-12-9" + us + "" + rs
        let tasks = ThingsScript.parse(text)
        #expect(tasks.map(\.remoteID) == ["A1b2", "C3d4", "E5f6"])
        #expect(tasks[0] == DueTask(app: .things, remoteID: "A1b2", title: "Book the boiler service", due: TaskDay(iso: "2026-11-30"), project: "Home"))
        #expect(tasks[1].due == nil)
        #expect(tasks[2].due == TaskDay(iso: "2026-12-09"))
        #expect(ThingsScript.parse("").isEmpty)
    }
}

@Suite struct DueTaskTests {
    @Test func orderAndWhen() {
        let a = DueTask(app: .todoist, remoteID: "a", title: "No time", due: today)
        let b = DueTask(app: .todoist, remoteID: "b", title: "Overdue", due: today.adding(days: -3))
        let c = DueTask(app: .todoist, remoteID: "c", title: "At two", due: today, time: "14:00")
        let d = DueTask(app: .things, remoteID: "d", title: "Yesterday", due: today.adding(days: -1))
        let e = DueTask(app: .things, remoteID: "e", title: "Later deadline", due: today.adding(days: 5))
        #expect(DueTasks.ordered([a, b, c, d, e], today: today).map(\.remoteID) == ["b", "d", "c", "a", "e"])
        #expect(b.whenText(today: today, calendar: gmt) == "Overdue · Sun")
        #expect(d.whenText(today: today, calendar: gmt) == "Overdue · yesterday")
        #expect(DueTask(app: .todoist, remoteID: "x", title: "x", due: today.adding(days: -10)).whenText(today: today, calendar: gmt) == "Overdue · 22 Nov")
        #expect(c.whenText(today: today, calendar: gmt) == "Today 14:00")
        #expect(e.whenText(today: today, calendar: gmt) == "Today")
        #expect(b.isOverdue(today: today) && !a.isOverdue(today: today))
    }
}
