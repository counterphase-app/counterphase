// Track (W), end to end on a real (in-memory) store: the table and its migration, the watcher closing a tracker on a
// person's reply and never on an automatic acknowledgement, the chooser archiving with Undo, the Brief card's Follow
// up / Still waiting / Done, Agenda's row, and the composer's switch. Synthetic names only (Acme Repairs, Ada).

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

private enum FlowClock {
    static var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        c.locale = Locale(identifier: "en_GB")
        return c
    }
    static func date(_ day: Int, _ hour: Int = 10, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
    }
    static func ts(_ d: Date) -> Timestamp { Timestamp(d.timeIntervalSince1970) }
}

/// A clock the tests move.
@MainActor final class FollowUpTestNow {
    var date = FlowClock.date(9)
}

@MainActor @Suite struct MailFollowUpFlowTests {
    let account = "personal"
    let sentMid = "boiler-1@me.example"

    func header(_ mid: String, from: String, name: String, subject: String, snippet: String, at: Date, inReplyTo: String = "",
                refs: String = "", autoSubmitted: String = "", autoFlags: Int = 0) -> MessageHeader {
        var h = MessageHeader(mid: mid, account: account, ts: FlowClock.ts(at), fromName: name, fromAddr: from, toAddrs: "me@me.example",
                              subject: subject, inReplyTo: inReplyTo, refs: refs, autoSubmitted: autoSubmitted, snippet: snippet)
        h.autoFlags = autoFlags
        return h
    }

    func record(_ store: CounterphaseStore, _ h: MessageHeader, uid: Int64, role: FolderRole = .inbox) throws {
        let folder = role == .sent ? "Sent" : "INBOX"
        try store.record([FetchedMessage(header: h, location: LocationKey(account: account, folder: folder, uidvalidity: 1, uid: uid),
                                         role: role, flags: role == .sent ? ["\\Seen"] : [])], now: h.ts)
    }

    /// My mail to Acme Repairs, sent on Monday 7 December at 11:00.
    func seedSent(_ store: CounterphaseStore) throws {
        try record(store, header(sentMid, from: "me@me.example", name: "Me", subject: "Boiler repair booking",
                                 snippet: "Could you book a visit for the boiler?", at: FlowClock.date(7, 11)), uid: 1, role: .sent)
    }

    func center(_ store: CounterphaseStore, now: FollowUpTestNow) -> FollowUpCenter {
        let c = FollowUpCenter(store: MailFollowUpStore(store.db), calendar: FlowClock.calendar, now: { now.date })
        return c
    }

    func waiting(createdAt: Date = FlowClock.date(7, 11), due: Date = FlowClock.date(9, 8)) -> MailFollowUp {
        MailFollowUp(account: account, msgID: sentMid, threadRoot: sentMid, subject: "Boiler repair booking", counterparty: "Acme Repairs",
                     counterpartyAddr: "bookings@acme-repairs.example", dueAt: FlowClock.ts(due), createdAt: FlowClock.ts(createdAt))
    }

    // MARK: SQLite

    @Test func theTableAndTheAutoFlagsColumnExistAfterMigration() throws {
        let store = try CounterphaseStore.inMemory()
        let columns = try store.db.read { db in try db.columns(in: "mail_followup").map(\.name) }
        for c in ["id", "msg_id", "thread_root", "subject", "counterparty", "mode", "due_at", "created_at", "status", "reminder_id",
                  "snooze_count", "note"] {
            #expect(columns.contains(c), "\(c)")
        }
        try record(store, header("ack@acme-repairs.example", from: "bookings@acme-repairs.example", name: "Acme Repairs",
                                 subject: "Re: Boiler repair booking", snippet: "Received.", at: FlowClock.date(7, 11, 1),
                                 autoFlags: AutoReplyFlags.nullReturnPath | AutoReplyFlags.responseSuppress), uid: 2)
        let flags = try store.db.read { try Int.fetchOne($0, sql: "SELECT auto_flags FROM message WHERE mid = 'ack@acme-repairs.example'") }
        #expect(flags == 3)
        #expect(try store.message(mid: "ack@acme-repairs.example")?.header.autoFlags == 3)
    }

    @Test func trackersPersistAndOneTimerPerConversation() throws {
        let store = try CounterphaseStore.inMemory()
        let s = MailFollowUpStore(store.db)
        let first = try s.track(waiting())
        #expect(first.id > 0)
        #expect(try s.open().map(\.id) == [first.id])
        // Tracking the same conversation again moves the check-in instead of stacking a second tracker.
        let again = try s.track(waiting(due: FlowClock.date(11, 8)))
        #expect(try s.open().count == 1)
        #expect(try s.open().first?.dueAt == FlowClock.ts(FlowClock.date(11, 8)))
        try s.stillWaiting(again.id, until: FlowClock.ts(FlowClock.date(16, 8)))
        let moved = try #require(try s.get(again.id))
        #expect(moved.snoozeCount == 1 && moved.dueAt == FlowClock.ts(FlowClock.date(16, 8)))
        try s.setReminder(again.id, reminderID: "EK-1")
        #expect(try s.get(again.id)?.reminderID == "EK-1")
        try s.setStatus(again.id, .done, at: FlowClock.ts(FlowClock.date(9)))
        #expect(try s.open().isEmpty)
        try s.restore(moved)
        #expect(try s.open().map(\.id) == [again.id], "Undo puts it back as it was")
        #expect(try s.due(now: FlowClock.ts(FlowClock.date(20))).count == 1)
        #expect(try s.forMessage(mid: sentMid).count == 1)
    }

    // MARK: Auto-resolution

    @Test func anAcknowledgementKeepsWaitingAndARealReplyCloses() async throws {
        let store = try CounterphaseStore.inMemory()
        try seedSent(store)
        let now = FollowUpTestNow()
        let c = center(store, now: now)
        _ = try MailFollowUpStore(store.db).track(waiting())
        c.reload()
        // Their automatic acknowledgement a minute later: still waiting.
        try record(store, header("ack@acme-repairs.example", from: "bookings@acme-repairs.example", name: "Acme Repairs",
                                 subject: "Re: Boiler repair booking",
                                 snippet: "Your enquiry has been received and will be reviewed during office hours.",
                                 at: FlowClock.date(7, 11, 1), inReplyTo: "<\(sentMid)>", refs: "<\(sentMid)>",
                                 autoSubmitted: "auto-replied"), uid: 2)
        #expect(await c.watch(own: ["me@me.example"]).isEmpty)
        #expect(c.trackers.count == 1, "an acknowledgement never cancels a Waiting tracker")
        // An out-of-office with no headers at all, by its words: still waiting.
        try record(store, header("ooo@acme-repairs.example", from: "ada@acme-repairs.example", name: "Ada",
                                 subject: "Out of office: Boiler repair booking", snippet: "I am out of the office until Monday.",
                                 at: FlowClock.date(8, 9), inReplyTo: "<\(sentMid)>", refs: "<\(sentMid)>"), uid: 3)
        #expect(await c.watch(own: ["me@me.example"]).isEmpty)
        #expect(c.trackers.count == 1)
        // Ada's real answer: closed quietly, and the reply is lifted with its note.
        try record(store, header("real@acme-repairs.example", from: "ada@acme-repairs.example", name: "Ada",
                                 subject: "Re: Boiler repair booking", snippet: "We can come on Thursday at 9.",
                                 at: FlowClock.date(8, 15), inReplyTo: "<\(sentMid)>", refs: "<\(sentMid)>"), uid: 4)
        let closed = await c.watch(own: ["me@me.example"])
        #expect(closed.count == 1)
        #expect(c.trackers.isEmpty)
        #expect(c.answered == ["real@acme-repairs.example"])
        let reply = MailItem(id: 4, mid: "real@acme-repairs.example", account: account, from: "Ada", addr: "ada@acme-repairs.example",
                             subject: "Re: Boiler repair booking", ts: FlowClock.ts(FlowClock.date(8, 15)))
        let tagged = FollowUpReplies.tag([reply], answered: c.answered)
        #expect(tagged.first?.why == FollowUpText.replyNote)
        #expect(tagged.first?.lane == .needsYou)
        let status = try MailFollowUpStore(store.db).forMessage(mid: sentMid).first
        #expect(status?.status == .resolved && status?.resolvedMid == "real@acme-repairs.example")
    }

    @Test func myOwnChaseInTheThreadDoesNotCloseIt() async throws {
        let store = try CounterphaseStore.inMemory()
        try seedSent(store)
        let c = center(store, now: FollowUpTestNow())
        _ = try MailFollowUpStore(store.db).track(waiting())
        try record(store, header("chase@me.example", from: "me@me.example", name: "Me", subject: "Re: Boiler repair booking",
                                 snippet: "Any news?", at: FlowClock.date(9, 9), inReplyTo: "<\(sentMid)>", refs: "<\(sentMid)>"),
                   uid: 5, role: .sent)
        #expect(await c.watch(own: []).isEmpty)
        #expect(c.trackers.first?.sinceAt == FlowClock.ts(FlowClock.date(9, 9)), "the count restarts from my new message")
    }

    // MARK: The chooser

    @Test func trackingArchivesWithUndoAndGuessesWaitingForSentMail() throws {
        let store = try CounterphaseStore.inMemory()
        let now = FollowUpTestNow()
        let c = center(store, now: now)
        var archived: [Int64] = [], undone = 0
        c.archive = { archived.append($0.id); return true }
        c.undoArchive = { undone += 1 }
        let ack = MailItem(id: 9, mid: "ack@acme-repairs.example", account: account, from: "Acme Repairs",
                           addr: "bookings@acme-repairs.example", subject: "Re: Boiler repair booking", ts: FlowClock.ts(FlowClock.date(7, 11, 1)),
                           snippet: "Your enquiry has been received and will be reviewed during office hours.")
        c.begin(for: ack)
        #expect(c.draft?.mode == .waitingForReply, "an automatic acknowledgement guesses Waiting")
        #expect(c.choices.first?.title == "2 working days")
        #expect(c.handle(.enter))
        #expect(c.draft == nil)
        #expect(archived == [9])
        let tracked = try #require(c.trackers.first)
        #expect(tracked.dueAt == FlowClock.ts(FlowClock.date(11, 8)), "Wednesday + 2 working days is Friday 08:00")
        #expect(tracked.counterparty == "Acme Repairs")
        #expect(c.notice?.line == "Waiting on Acme Repairs · check Fri 11 Dec")
        #expect(try MailFollowUpStore(store.db).open().count == 1)
        c.undo()
        #expect(undone == 1)
        #expect(c.trackers.isEmpty)
        #expect(try MailFollowUpStore(store.db).open().isEmpty)
    }

    @Test func tabFlipsToSomethingToDoAndEscCancels() throws {
        let c = center(try CounterphaseStore.inMemory(), now: FollowUpTestNow())
        let ask = MailItem(id: 10, mid: "form@example.org", account: account, from: "Ada", addr: "ada@example.org",
                           subject: "Signed form", ts: FlowClock.ts(FlowClock.date(8)), needs: .action,
                           action: "Send signed form to Ada", snippet: "Please return the signed form by Friday.")
        c.begin(for: ask)
        #expect(c.draft?.mode == .action)
        #expect(c.draft?.title == "Send signed form to Ada")
        #expect(c.choices.first?.title == "On the day")
        _ = c.handle(.char("\t"))
        #expect(c.draft?.mode == .waitingForReply)
        _ = c.handle(.escape)
        #expect(c.draft == nil && c.trackers.isEmpty)
    }

    @Test func somethingToDoAddsALinkedReminderWithAnAlert() async throws {
        let store = try CounterphaseStore.inMemory()
        let c = center(store, now: FollowUpTestNow())
        let writer = RecordingReminders()
        c.reminders = writer
        c.archive = { _ in false }
        let ask = MailItem(id: 11, mid: "form@example.org", account: account, from: "Ada", addr: "ada@example.org",
                           subject: "Signed form", ts: FlowClock.ts(FlowClock.date(8)), inbox: false, needs: .action,
                           action: "Send signed form to Ada", snippet: "Please return the signed form by Friday.")
        c.begin(for: ask)
        c.choose(1)
        for _ in 0..<50 where c.trackers.first?.reminderID == nil { await Task.yield() }
        let added = await writer.added
        #expect(added.count == 1)
        #expect(added.first?.title == "Send signed form to Ada")
        #expect(added.first?.notes == "From Counterphase: message://%3Cform@example.org%3E")
        #expect(added.first?.alarm == 0, "a real alert at the due time")
        #expect(c.trackers.first?.reminderID == "EK-42")
        #expect(try MailFollowUpStore(store.db).open().first?.reminderID == "EK-42")
        #expect(c.tracker(reminderID: "EK-42")?.msgID == "form@example.org")
    }

    // MARK: The Brief card

    @Test func briefCardFollowUpStillWaitingAndDone() throws {
        let store = try CounterphaseStore.inMemory()
        let now = FollowUpTestNow()
        now.date = FlowClock.date(9, 10)
        let c = center(store, now: now)
        _ = try MailFollowUpStore(store.db).track(waiting())
        c.reload()
        let card = try #require(c.briefCards.first)
        #expect(card.noReplyLine(now: c.nowStamp) == "No reply from Acme Repairs · 1 day")

        // Follow up opens the original thread with a polite chase; nothing is sent.
        var opened: [(MailFollowUp, String?)] = []
        c.openMail = { opened.append(($0, $1)) }
        c.followUp(card)
        #expect(opened.count == 1)
        #expect(opened.first?.1 == "I'm following up on my message of Monday 7 December, below. Could you let me know where this stands?")
        #expect(c.trackers.count == 1, "following up does not close it: sending re-arms it")

        // Still waiting: three more working days, the card leaves.
        c.stillWaiting(card)
        #expect(c.briefCards.isEmpty)
        let moved = try #require(c.trackers.first)
        #expect(moved.dueAt == FlowClock.ts(FlowClock.date(14, 8)) && moved.snoozeCount == 1)
        c.undo()
        #expect(c.briefCards.count == 1, "Undo brings the card back")

        // Done: stops tracking.
        c.done(try #require(c.briefCards.first))
        #expect(c.trackers.isEmpty)
        #expect(try MailFollowUpStore(store.db).open().isEmpty)
        c.undo()
        #expect(c.trackers.count == 1)
    }

    @Test func aCardFoldsIntoStillToDoAfterThreeDays() throws {
        let store = try CounterphaseStore.inMemory()
        let now = FollowUpTestNow()
        now.date = FlowClock.date(14, 10)
        let c = center(store, now: now)
        _ = try MailFollowUpStore(store.db).track(waiting(due: FlowClock.date(9, 8)))
        c.reload()
        #expect(c.briefCards.isEmpty)
        #expect(c.folded.count == 1)
        #expect(c.waitingLabel == "Waiting · 1 · 1 due")
    }

    // MARK: Agenda

    @Test func agendaShowsTrackersOnTheirDayAndOpensTheMail() {
        let cal = FlowClock.calendar, now = FlowClock.date(9, 10)
        let checkFriday = MailFollowUp(id: 1, account: account, msgID: sentMid, subject: "Boiler repair booking", counterparty: "Acme Repairs",
                                       dueAt: FlowClock.ts(FlowClock.date(11, 8)), createdAt: FlowClock.ts(FlowClock.date(7)))
        let missed = MailFollowUp(id: 2, account: account, msgID: "old@me.example", subject: "Quote", counterparty: "Ada",
                                  dueAt: FlowClock.ts(FlowClock.date(8, 8)), createdAt: FlowClock.ts(FlowClock.date(4)))
        let action = MailFollowUp(id: 3, account: account, msgID: "form@example.org", subject: "Signed form", mode: .action,
                                  dueAt: FlowClock.ts(FlowClock.date(10, 9)), createdAt: FlowClock.ts(FlowClock.date(9)), reminderID: "EK-1",
                                  note: "Send signed form to Ada")
        let actionNoReminder = MailFollowUp(id: 4, account: account, msgID: "form2@example.org", subject: "Second form", mode: .action,
                                            dueAt: FlowClock.ts(FlowClock.date(10, 9)), createdAt: FlowClock.ts(FlowClock.date(9)),
                                            note: "Send the second form")
        let reminder = ReminderItem(id: "EK-1", title: "Send signed form to Ada", list: "Reminders", due: FlowClock.ts(FlowClock.date(10, 9)))
        let index = UpcomingBuckets.build(events: [], reminders: [reminder], parcels: [], now: now, days: 7, calendar: cal,
                                          followUps: [checkFriday, missed, action, actionNoReminder])
        let friday = index.days[2].anyTime.filter { $0.kind == .followUp }
        #expect(friday.map(\.title) == ["Check: Acme Repairs, Boiler repair booking"])
        #expect(friday.first?.id == "f:1")
        #expect(index.stillDue.contains { $0.id == "f:2" && $0.overdue }, "a missed check-in is still due")
        #expect(!index.days[1].items.contains { $0.id == "f:3" }, "its reminder shows instead")
        #expect(index.days[1].anyTime.contains { $0.id == "f:4" && $0.title == "Send the second form" })
        #expect(UpcomingSpan.summarise(index, from: 0, to: 7).countText == "1 reminder", "trackers are left out of day counts")
    }

    @Test func agendaRowOpensTheExactMail() async {
        let reminders = RemindersViewModel.fixtures()
        let model = UpcomingModel(reminders: reminders, roles: DefaultsListRoles(), calendar: FlowClock.calendar, now: { FlowClock.date(9, 10) })
        let f = MailFollowUp(id: 7, account: account, msgID: sentMid, subject: "Boiler repair booking", counterparty: "Acme Repairs",
                             dueAt: FlowClock.ts(FlowClock.date(9, 8)), createdAt: FlowClock.ts(FlowClock.date(7)))
        var opened: [MailFollowUp] = [], finished: [MailFollowUp] = []
        model.openFollowUp = { opened.append($0) }
        model.finishFollowUp = { finished.append($0) }
        let item = UpcomingItem(id: "f:7", kind: .followUp, title: "Check: Acme Repairs", followUp: f)
        model.open(item)
        #expect(opened.map(\.id) == [7])
    }

    // MARK: The composer and the shell

    @Test func followUpOpensAReplyWithTheChaseInGreyAndTheSwitchOn() {
        let shell = ShellModel.fixtures(tab: .mail)
        let item = try! #require(shell.mail.storeItems.first { shell.mail.canReply($0) })
        shell.mail.startChase(item, text: "I'm following up on my message of Monday 7 December, below.")
        #expect(shell.mail.compose?.ghost?.text == "I'm following up on my message of Monday 7 December, below.")
        #expect(shell.mail.compose?.trackIfNoReply == true)
        #expect(shell.mail.compose?.text.isEmpty == true, "the chase is a proposal, never the reply itself")
        shell.mail.toggleTrackIfNoReply()
        #expect(shell.mail.compose?.trackIfNoReply == false)
    }

    @Test func aSentReplyWithTheSwitchOnWritesAWaitingTracker() throws {
        let store = try CounterphaseStore.inMemory()
        let shell = ShellModel.fixtures(tab: .mail)
        shell.followUps.store = MailFollowUpStore(store.db)
        shell.followUps.calendar = FlowClock.calendar
        let item = try #require(shell.mail.storeItems.first { !$0.mine })
        shell.mail.onTrackedSend(item, item.account, "Re: " + item.subject, [item.addr], nil)
        let f = try #require(try MailFollowUpStore(store.db).open().first)
        #expect(f.mode == .waitingForReply)
        #expect(f.msgID == item.mid && f.counterparty == item.from && f.counterpartyAddr == item.addr.lowercased())
        // A new message waits on the Message-ID it was sent with.
        shell.mail.onTrackedSend(nil, "personal", "Quote please", ["ada@example.org"], "abc-123@me.example")
        #expect(try MailFollowUpStore(store.db).open().contains { $0.threadRoot == "abc-123@me.example" })
    }

    @Test func newMailWithTheSwitchOnCarriesAKnownMessageID() {
        var compose = NewMailCompose(fromOptions: [ReplyFromOption(accountID: "personal", address: "me@me.example")], to: ["ada@example.org"],
                                     subject: "Quote please")
        #expect(compose.request().messageID == nil, "off by default")
        compose.trackIfNoReply = true
        let mid = compose.request().messageID
        #expect(mid?.hasSuffix("@me.example") == true)
        #expect(FollowUpComposerChip.suggests(text: "Could you send a quote?", to: ["ada@example.org"]))
        #expect(!FollowUpComposerChip.suggests(text: "Could you send a quote?", to: ["no-reply@example.org"]))
        #expect(!FollowUpComposerChip.suggests(text: "Thanks, all good.", to: ["ada@example.org"]))
    }

    @Test func wKeyOpensTheChooserFromMail() {
        let shell = ShellModel.fixtures(tab: .mail)
        guard let row = shell.mail.rows.first(where: { $0.item != nil }) else { return }
        shell.mail.select(row.id)
        guard shell.mail.current != nil else { return }
        #expect(shell.handle(.char("w")))
        #expect(shell.followUps.isChoosing)
        #expect(shell.handle(.escape))
        #expect(!shell.followUps.isChoosing)
    }
}

/// Records reminders instead of writing to EventKit.
private actor RecordingReminders: ReminderWriting {
    struct Added: Sendable { var title: String; var notes: String; var due: Date; var alarm: Int }
    private(set) var added: [Added] = []
    func lists() async throws -> [ReminderListChoice] { [] }
    func addReminder(title: String, notes: String, due: Date, alarmMinutesBefore: Int, listID: String?) async throws -> String {
        added.append(Added(title: title, notes: notes, due: due, alarm: alarmMinutesBefore))
        return "EK-42"
    }
}
