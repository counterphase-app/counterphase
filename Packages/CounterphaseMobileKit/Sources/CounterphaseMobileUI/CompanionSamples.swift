// Synthetic data for previews, the demo mode (also what App Review will see), screenshots and the snapshot tests.
// Invented people and organisations only; nothing here comes from a real mailbox, calendar or agent.

import Foundation
import CounterphaseSync
import CounterphaseMobileCore
import CounterphaseMobileServices

public enum CompanionSamples {
    /// A fixed morning: Friday 4 December 2026, 07:40 UTC.
    public static let morning = Date(timeIntervalSince1970: 1_796_370_000)
    public static let macID = "sample-mac"

    static func ago(_ minutes: Double, from now: Date) -> Date { now.addingTimeInterval(-minutes * 60) }
    static func ahead(_ minutes: Double, from now: Date) -> Date { now.addingTimeInterval(minutes * 60) }

    static func id(_ n: String) -> String { MailCardID.make(account: "sample", messageID: "<\(n)@example.com>") }

    public static func mail(now: Date = morning) -> [MailCard] {
        [
            MailCard(id: id("a1"), from: "Sam Rivera", subject: "Venue for the 12th",
                     line: "Asks you to pick one of two venues by Friday.", place: .needsYou, received: ago(25, from: now),
                     needsReply: true,
                     replies: [ReplyChip(label: "The boathouse", body: "Hi Sam,\n\nThe boathouse, please.\n\nThanks,\nAlex"),
                               ReplyChip(label: "Ask for prices", body: "Hi Sam,\n\nCould you send both prices first?\n\nThanks,\nAlex")]),
            MailCard(id: id("a2"), from: "Northwind Dental", subject: "Appointment moved",
                     line: "Your check-up moves to Tuesday 9 December, 10:30.", place: .needsYou, received: ago(80, from: now)),
            MailCard(id: id("a3"), from: "Priya Shah", subject: "Draft for review",
                     line: "Shares the Q1 draft and wants comments this week.", place: .needsYou, received: ago(140, from: now),
                     needsReply: true,
                     replies: [ReplyChip(label: "Thursday works", body: "Hi Priya,\n\nI'll send comments by Thursday.\n\nAlex")]),
        ]
    }

    public static func triage(now: Date = morning) -> [MailCard] {
        mail(now: now) + [
            MailCard(id: id("b1"), from: "The Weekly Field Notes", subject: "Rivers, maps and a new trail",
                     line: "A long read on mapping old river routes.", place: .worthReading, received: ago(300, from: now), unread: true),
            MailCard(id: id("b2"), from: "Harbour Books", subject: "Your order has shipped",
                     line: "Arrives Saturday; tracking inside.", place: .held, received: ago(420, from: now), unread: false,
                     why: "Shipping notices wait in Held back."),
            MailCard(id: id("b3"), from: "Cedar Running Club", subject: "Sunday route",
                     line: "10 km along the canal, meeting at 8:30.", place: .worthReading, received: ago(600, from: now)),
            MailCard(id: id("b4"), from: "Lumen Energy", subject: "Your December statement",
                     line: "£62.10, paid by direct debit on the 15th.", place: .held, received: ago(900, from: now),
                     why: "Statements you never reply to wait here."),
        ]
    }

    static func events(now: Date) -> [EventCard] {
        [
            EventCard(id: "e1", title: "Design review", start: ahead(80, from: now), end: ahead(140, from: now),
                      location: "Room 4", color: "#5B9CF0", externalID: "SAMPLE-E1", prep: "Bring the two venue options."),
            EventCard(id: "e2", title: "Lunch with Jordan", start: ahead(290, from: now), end: ahead(350, from: now),
                      location: "Café Lumen", color: "#3FB27F", externalID: "SAMPLE-E2"),
            EventCard(id: "e3", title: "Run club", start: ahead(610, from: now), end: ahead(670, from: now),
                      location: "Canal path", color: "#E58A3A", externalID: "SAMPLE-E3"),
        ]
    }

    static func reminders(now: Date) -> [ReminderCard] {
        [
            ReminderCard(id: "r2", title: "Send slides to Priya", list: "Work", due: ago(30, from: now), externalID: "SAMPLE-R2"),
            ReminderCard(id: "r1", title: "Renew bike insurance", list: "Home", due: ahead(60, from: now), externalID: "SAMPLE-R1"),
        ]
    }

    public static func brief(now: Date = morning, calendar: Calendar = .current) -> BriefSnapshot {
        BriefSnapshot(
            composed: now, device: macID, greeting: Greeting.line(mac: nil, composed: nil, name: "Alex", now: now, calendar: calendar),
            mail: mail(now: now), mailMore: 2,
            events: events(now: now),
            reminders: reminders(now: now),
            questions: questions(now: now),
            held: 14, worthReading: 4, triage: triage(now: now), name: "Alex", outThere: ["x1", "f1", "f3"])
    }

    static func questions(now: Date) -> [AgentQuestionCard] {
        [
            AgentQuestionCard(id: "q1", agent: "Codex", question: "Run the migration on staging?", choices: ["Approve", "Not yet"],
                              asked: ago(4, from: now), answerable: true, model: "GPT-6.2", project: "garden-planner"),
            AgentQuestionCard(id: "q2", agent: "Trip planner", question: "Book the 08:12 or the 09:40 train on Saturday?",
                              choices: ["08:12", "09:40"], asked: ago(15, from: now), answerable: true, model: "Opus 5.5"),
        ]
    }

    public static func agents(now: Date = morning) -> AgentsSnapshot {
        AgentsSnapshot(
            composed: now, device: macID,
            agents: [AgentInfo(id: "hermes", name: "Hermes", mark: "h", route: .unattended),
                     AgentInfo(id: "codex", name: "Codex", mark: "c", route: .attended),
                     AgentInfo(id: "claude-code", name: "Claude Code", mark: "a", route: .attended),
                     AgentInfo(id: "trip", name: "Trip planner", route: .none)],
            questions: questions(now: now),
            runs: [
                AgentRunCard(id: "run1", agent: "Claude Code", model: "Fable 5.2", project: "garden-planner", state: .running,
                             title: "Refactor the sync tests", step: "Refactoring sync tests", started: ago(12, from: now),
                             updated: ago(1, from: now)),
                AgentRunCard(id: "run2", agent: "Hermes", model: "Opus 5.5", state: .running, title: "Newsletter digest",
                             step: "Reading 14 newsletters", started: ago(3, from: now), updated: now),
            ],
            finished: [
                AgentRunCard(id: "run0", agent: "Hermes", model: "Opus 5.5", state: .finished, title: "Sorted the receipts folder",
                             started: ago(300, from: now), updated: ago(260, from: now)),
                AgentRunCard(id: "run-1", agent: "Codex", model: "GPT-6.2", state: .finished, title: "Fixed the flaky login test",
                             started: ago(500, from: now), updated: ago(470, from: now)),
            ])
    }

    public static func reading(now: Date = morning) -> ReadingSnapshot {
        ReadingSnapshot(composed: now, device: macID, items: [
            ReadingItem(id: "s1", kind: .article, title: "Why quiet mornings make better days", source: "Slow Notes",
                        gist: "A short essay on starting without the phone.", minutes: 6, saved: ago(60 * 20, from: now),
                        text: "Offline text"),
            ReadingItem(id: "s2", kind: .video, title: "Building a timber shed in a weekend", source: "Workshop Hours",
                        gist: "Step by step, with a materials list.", minutes: 18, saved: ago(60 * 30, from: now)),
            ReadingItem(id: "s3", kind: .mail, title: "Rivers, maps and a new trail", source: "The Weekly Field Notes",
                        gist: "Kept from Mail for later.", minutes: 9, saved: ago(60 * 50, from: now), text: "Offline text"),
            ReadingItem(id: "f1", kind: .article, shelf: .forYou, title: "The quiet inbox", source: "Field Notes Weekly",
                        gist: "Tools earn trust when they end.", minutes: 9, saved: ago(90, from: now),
                        text: "Offline text", why: "Why finishing beats filling."),
            ReadingItem(id: "x1", kind: .post, shelf: .x, title: "Small teams ship the calm tools", source: "X via Grok",
                        gist: "A thread on why the best focus apps come from teams of three.", minutes: 2,
                        saved: ago(120, from: now), author: "Rae Okafor", handle: "@raebuilds",
                        why: "Matches your notes on calm software."),
            ReadingItem(id: "f3", kind: .article, shelf: .feeds, title: "City cycling lanes, one year on", source: "Urban Ways",
                        gist: "What changed after the new lanes opened.", minutes: 5, saved: ago(200, from: now),
                        why: "You read the first part in May."),
            ReadingItem(id: "f2", kind: .post, shelf: .forYou, title: "A thread on sourdough timings", source: "Bluesky · @bakes",
                        gist: "Practical notes on proofing in winter.", minutes: 2, saved: ago(200, from: now)),
        ])
    }

    /// The demo's own Calendar and Reminders: invented, the same occurrences as the sample Brief (so the Mac's prep note
    /// merges), with one event only the phone knows about. Never the real Calendar.
    public static func calendar(now: Date = morning) -> FakeCalendarService {
        var phoneEvents = events(now: now)
        phoneEvents.append(EventCard(id: "e4", title: "Call with the landlord", start: ahead(170, from: now),
                                     end: ahead(185, from: now), location: "Phone", color: "#B07CE8", externalID: "SAMPLE-E4"))
        let phone = phoneEvents.map { e in
            EventCard(id: "phone-" + e.id, title: e.title, start: e.start, end: e.end, location: e.location, color: e.color,
                      externalID: e.externalID)
        }
        let phoneReminders = reminders(now: now).map { r in
            ReminderCard(id: "phone-" + r.id, title: r.title, list: r.list, due: r.due, externalID: r.externalID)
        }
        return FakeCalendarService(access: .granted, events: phone, reminders: phoneReminders)
    }
}
