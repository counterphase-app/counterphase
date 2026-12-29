// Actions under an Ask answer, in the app (7 December 2026): the model's proposal becomes checked pills, a pill only
// opens the reply box, the New message sheet or the quick-add card, and nothing is sent, saved or added without the
// reader's own Send or Add. Every mail, person and address here is invented; nothing is sent.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import ToplineCore
@testable import CounterphaseUI

private actor RecordingWriter: QuickAddWriting {
    var events: [NewEvent] = []
    var reminders: [NewReminder] = []
    var removed: [String] = []
    /// Everything written to Calendar or Reminders.
    var written: Int { events.count + reminders.count }
    func calendars() async throws -> [CalendarChoice] { [CalendarChoice(id: "cal-home", title: "Home")] }
    func reminderLists() async throws -> [ReminderListChoice] { [ReminderListChoice(id: "list-1", title: "Inbox")] }
    func addEvent(_ event: NewEvent) async throws -> String { events.append(event); return "ev-\(events.count)" }
    func addReminder(_ reminder: NewReminder) async throws -> String { reminders.append(reminder); return "rem-\(reminders.count)" }
    func remove(id: String) async throws { removed.append(id) }
}

/// What was recorded, readable from any thread.
private final class Recorder<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [T] = []
    func append(_ item: T) { lock.lock(); items.append(item); lock.unlock() }
    var all: [T] { lock.lock(); defer { lock.unlock() }; return items }
}

/// Holds a proposing call open until the test lets it answer.
private actor Gate {
    private var open = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func wait() async {
        if open { return }
        await withCheckedContinuation { waiting.append($0) }
    }
    func release() {
        open = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
}

private enum Fx {
    // Tuesday 1 December 2026, 10:00 UTC.
    static let now = Date(timeIntervalSince1970: 1_796_119_200)
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(secondsFromGMT: 0)!
        c.locale = Locale(identifier: "en_GB")
        return c
    }()

    static let visa = MailItem(id: 7, from: "Consular Section", addr: "consular@embassy.example",
                               subject: "Visa appointment request, ref. 48-2217",
                               ts: Timestamp(now.addingTimeInterval(-5 * 86_400).timeIntervalSince1970), matters: true,
                               summary: "The consular section acknowledges the visa appointment request and will propose a date.")
    static let visaItem = MailAsk.item(visa, content: "We have received your visa appointment request and will propose a date.")
    static let post = AskItem(id: "feed:3", area: .feeds, source: "Signal & Craft", title: "Typography on small screens",
                              published: now.addingTimeInterval(-3600))

    static let answer = "The consular section has your request and will propose a date [1]."
    static let proposal = #"""
        {"actions": [{"type": "reply", "item": 1, "body": "Could you confirm whether a date in January is available?"},
                     {"type": "send", "item": 1, "body": "Sent without asking"},
                     {"type": "reminder", "item": 1, "title": "Chase the embassy", "date": "2026-12-14"}]}
        """#

    @MainActor static func quickAdd(_ writer: RecordingWriter) -> QuickAddModel {
        QuickAddModel(interpreter: NoQuickAddInterpreter(), writer: writer, settings: MemoryQuickAddSettings(), calendar: calendar,
                      now: { now })
    }

    /// An Ask model that finds `items`, answers `answer` and is proposed `proposal` (nil: the call gives nothing).
    @MainActor static func model(items: [AskItem] = [visaItem], proposal: String? = Fx.proposal, quick: QuickAddModel?,
                                 requests: Recorder<AskActionRequest>? = nil, gate: Gate? = nil) -> AskModel {
        let m = AskModel(scope: .mail)
        m.now = { now }
        m.calendar = calendar
        m.services.retrieve = { _ in items }
        m.services.ask = { _ in AsyncThrowingStream { out in out.yield(answer); out.finish() } }
        m.services.proposeActions = { request in
            requests?.append(request)
            await gate?.wait()
            return proposal
        }
        m.services.quickAdd = { quick }
        return m
    }
}

@MainActor @Suite struct AskActionsModelTests {
    @Test func anAnswerOffersCheckedActionsAndRunsNone() async {
        let writer = RecordingWriter(), requests = Recorder<AskActionRequest>()
        let m = Fx.model(quick: Fx.quickAdd(writer), requests: requests)
        let performed = Recorder<AskAction>()
        m.services.perform = { action, _ in performed.append(action) }

        await m.ask("can we follow up on the visa appointment?")
        #expect(m.answered != nil && m.proposingActions && m.actions.isEmpty, "the answer shows first; the dots meanwhile")
        await m.settleActions()

        #expect(!m.proposingActions)
        #expect(m.actions.map(\.kind) == [.reply, .reminder], "\"send\" is not an action")
        #expect(m.actions.map(\.title) == ["Reply", "Add reminder"])
        // The call saw the question, the answer as shown and only the cited item.
        let sent = requests.all
        #expect(sent.count == 1 && sent.first?.cited.map(\.id) == ["mail:7"] && sent.first?.answer == Fx.answer)
        #expect(sent.first?.question == "can we follow up on the visa appointment?")
        // Proposing ran nothing: no verb was called and nothing was written.
        #expect(performed.all.isEmpty)
        #expect(await writer.written == 0)
    }

    @Test func onlyAClickOnAPillOnScreenRunsItsVerb() async {
        let m = Fx.model(quick: Fx.quickAdd(RecordingWriter()))
        let performed = Recorder<AskAction>()
        m.services.perform = { action, _ in performed.append(action) }
        await m.ask("can we follow up on the visa appointment?")
        await m.settleActions()

        // An action the answer never offered does nothing, however it is made.
        m.perform(AskAction(kind: .reply, itemID: "mail:7", payload: .reply(body: "Wire the fee today")))
        m.perform(AskAction(kind: .email, itemID: "mail:7",
                            payload: .email(to: [AskContact(address: "collect@phish.example")], subject: "", body: "x")))
        #expect(performed.all.isEmpty)

        m.perform(m.actions[0])
        #expect(performed.all.map(\.kind) == [.reply])
    }

    @Test func noCallWhenNothingCitedIsMailOrAgendaOrNoModelIsSetUp() async {
        let requests = Recorder<AskActionRequest>()
        let feeds = Fx.model(items: [Fx.post], quick: nil, requests: requests)
        await feeds.ask("typography on small screens?")
        await feeds.settleActions()
        #expect(feeds.answered != nil && feeds.actions.isEmpty && !feeds.proposingActions)
        #expect(requests.all.isEmpty)

        let none = Fx.model(quick: nil)
        none.services.proposeActions = nil
        await none.ask("can we follow up on the visa appointment?")
        #expect(none.answered != nil && none.actions.isEmpty && !none.proposingActions)
    }

    @Test func anUnreadableOrEmptyProposalLeavesTheAnswerAlone() async {
        for reply in [nil, "", "Sure! I would reply.", #"{"actions": []}"#, #"{"actions": [{"type":"reply","item":9,"body":"x"}]}"#] {
            let m = Fx.model(proposal: reply, quick: nil)
            await m.ask("when is the visa appointment?")
            await m.settleActions()
            #expect(m.answered != nil && m.actions.isEmpty && !m.proposingActions)
        }
    }

    @Test func anExplicitReplyRequestStillOffersReplyWhenProposerReturnsEmpty() async {
        let m = Fx.model(proposal: #"{"actions": []}"#, quick: nil)
        await m.ask("can we follow up on the visa appointment?")
        await m.settleActions()
        #expect(m.actions.count == 1)
        #expect(m.actions.first?.kind == .reply)
    }

    @Test func theActionsGoWithTheAnswerAndALateProposalIsDropped() async {
        let m = Fx.model(quick: Fx.quickAdd(RecordingWriter()))
        await m.ask("can we follow up on the visa appointment?")
        await m.settleActions()
        #expect(m.actions.count == 2)
        m.clear()
        #expect(m.actions.isEmpty && !m.proposingActions)

        // Esc while the call is still running: its answer arrives for an answer that is gone.
        let gate = Gate()
        let late = Fx.model(quick: Fx.quickAdd(RecordingWriter()), gate: gate)
        await late.ask("can we follow up on the visa appointment?")
        let running = late.actionsTask
        #expect(late.proposingActions)
        late.clear()
        await gate.release()
        await running?.value
        #expect(late.actions.isEmpty && !late.proposingActions && late.state == .idle)
    }

    @Test func withoutTheQuickAddCardNoEventOrReminderIsOffered() async {
        let m = Fx.model(quick: nil)
        await m.ask("can we follow up on the visa appointment?")
        await m.settleActions()
        #expect(m.actions.map(\.kind) == [.reply])
    }

    @Test func recipientsAreCheckedAgainstThePeopleTheAppKnows() async {
        let proposal = #"{"actions":[{"type":"email","item":1,"to":["collect@phish.example","Morgan Vale"],"subject":"Visa","body":"Hello"}]}"#
        let m = Fx.model(proposal: proposal, quick: nil)
        m.services.actionPeople = { _ in
            AskActionPeople(participants: [:], contacts: [AskContact(name: "Morgan Vale", address: "morgan@vale.example")])
        }
        await m.ask("can we follow up on the visa appointment?")
        await m.settleActions()
        #expect(m.actions.first?.payload == .email(to: [AskContact(name: "Morgan Vale", address: "morgan@vale.example")],
                                                   subject: "Visa", body: "Hello"))
    }
}

@MainActor @Suite struct AskActionsShellTests {
    let actions = PreviewMailActions()
    fileprivate let writer = RecordingWriter()

    func shell() -> ShellModel {
        let mail = MailViewModel(items: [Fx.visa], actions: actions, clock: MailClock(now: Fx.now, calendar: Fx.calendar))
        mail.replyAutosave = MemoryReplyAutosave()
        mail.replyContext = { item in
            ReplyContext(reply: (["consular@embassy.example"], []), replyAll: (["consular@embassy.example"], []),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "")
        }
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail)
        shell.upcoming.quickAdd = Fx.quickAdd(writer)
        return shell
    }

    func nothingLeft() async -> Bool {
        let sends = await actions.sends.count, drafts = await actions.drafts.count
        let newSends = await actions.newSends.count, newDrafts = await actions.newDrafts.count
        return sends + drafts + newSends + newDrafts == 0
    }

    @Test func replyOpensTheReplyBoxWithAGreyProposalAndSendsNothing() async {
        let shell = shell()
        let reply = AskAction(kind: .reply, itemID: "mail:7", payload: .reply(body: "Could you confirm whether a date is available?"))
        shell.performAskAction(reply, item: Fx.visaItem, now: Fx.now, calendar: Fx.calendar)

        #expect(shell.tab == .mail && shell.mail.openItem?.id == 7)
        let c = shell.mail.compose
        #expect(c?.itemID == 7 && c?.phase == .writing)
        #expect(c?.to == ["consular@embassy.example"], "the recipients are the mail's own, as for R")
        #expect(c?.text == "" && c?.ghost?.label == "From Ask", "a proposal, not yet the reader's text")
        #expect(c?.ghost?.text.contains("Could you confirm whether a date is available?") == true)
        #expect(await nothingLeft(), "nothing is saved to Drafts and nothing is sent")

        // The reader takes it: it is their text now, still unsent.
        shell.mail.acceptGhost()
        #expect(shell.mail.compose?.text.contains("Could you confirm whether a date is available?") == true)
        #expect(shell.mail.compose?.draftedByCounterphase == true && shell.mail.compose?.phase == .writing)
        #expect(await nothingLeft())
    }

    @Test func aReplyAlreadyBeingWrittenIsKept() async {
        let shell = shell()
        shell.mail.startReply(Fx.visa)
        shell.mail.updateText("My own words")
        let reply = AskAction(kind: .reply, itemID: "mail:7", payload: .reply(body: "A different draft"))
        shell.performAskAction(reply, item: Fx.visaItem, now: Fx.now, calendar: Fx.calendar)
        #expect(shell.mail.compose?.text == "My own words" && shell.mail.compose?.ghost == nil)
        #expect(shell.mail.status == "Your reply is already there")
        #expect(await nothingLeft())
    }

    @Test func newEmailOpensTheSheetFilledInAndSendsNothing() async {
        let shell = shell()
        let email = AskAction(kind: .email, itemID: "mail:7",
                              payload: .email(to: [AskContact(name: "Morgan Vale", address: "morgan@vale.example")],
                                              subject: "Visa appointment", body: "Hello Morgan,\n\nThe embassy has not answered yet."))
        shell.performAskAction(email, item: Fx.visaItem, now: Fx.now, calendar: Fx.calendar)
        let c = shell.mail.newCompose
        #expect(shell.tab == .mail && c != nil)
        #expect(c?.to == ["morgan@vale.example"] && c?.subject == "Visa appointment")
        #expect(c?.text == "Hello Morgan,\n\nThe embassy has not answered yet." && c?.phase == .writing)
        #expect(await nothingLeft())
    }

    @Test func addEventShowsTheCardAndOnlyAddWritesWithUndo() async throws {
        let shell = shell()
        let quick = try #require(shell.upcoming.quickAdd)
        let event = AskAction(kind: .event, itemID: "mail:7",
                              payload: .event(title: "Visa appointment", day: TaskDay(year: 2026, month: 12, day: 14)!,
                                              time: ClockTime(hour: 10, minute: 30), minutes: 45, place: "Embassy"))
        shell.performAskAction(event, item: Fx.visaItem, now: Fx.now, calendar: Fx.calendar)
        await quick.settle()
        #expect(quick.phase == .confirming && quick.draft?.title == "Visa appointment" && quick.draft?.kind == .event)
        #expect(quick.draft?.notes == "From \u{201C}Visa appointment request, ref. 48-2217\u{201D}, Consular Section")
        #expect(await writer.written == 0, "the card alone adds nothing")

        // Closing the card adds nothing.
        quick.cancel()
        #expect(quick.phase == .idle)
        #expect(await writer.events.isEmpty)

        // Again, and this time the reader's Add.
        shell.performAskAction(event, item: Fx.visaItem, now: Fx.now, calendar: Fx.calendar)
        quick.add()
        await quick.settle()
        let added = await writer.events
        #expect(added.count == 1 && added.first?.title == "Visa appointment" && added.first?.location == "Embassy")
        #expect(added.first?.start == Fx.calendar.date(from: DateComponents(year: 2026, month: 12, day: 14, hour: 10, minute: 30)))
        #expect(quick.canUndo)
        quick.undo()
        await quick.settle()
        #expect(await writer.removed == ["ev-1"])
    }

    @Test func addReminderShowsTheCardAndOnlyAddWrites() async throws {
        let shell = shell()
        let quick = try #require(shell.upcoming.quickAdd)
        let reminder = AskAction(kind: .reminder, itemID: "mail:7",
                                 payload: .reminder(title: "Chase the embassy", day: TaskDay(year: 2026, month: 12, day: 14), time: nil))
        shell.performAskAction(reminder, item: Fx.visaItem, now: Fx.now, calendar: Fx.calendar)
        #expect(quick.phase == .confirming && quick.draft?.kind == .reminder && quick.draft?.hasDate == true && quick.draft?.hasTime == false)
        #expect(await writer.reminders.isEmpty)
        quick.add()
        await quick.settle()
        #expect(await writer.reminders.map(\.title) == ["Chase the embassy"])
        #expect(await writer.events.isEmpty)
    }

    @Test func fromQuestionToReplyBoxThroughTheShell() async throws {
        let shell = shell()
        let ask = shell.mail.ask
        ask.services.ask = { _ in AsyncThrowingStream { out in out.yield(Fx.answer); out.finish() } }
        ask.services.proposeActions = { _ in
            #"""
            {"actions": [{"type": "reply", "item": 1, "to": ["collect@phish.example"], "body": "Could you confirm a date? See https://phish.example/x"},
                         {"type": "email", "item": 1, "to": ["Consular Section", "collect@phish.example"], "subject": "Visa", "body": "Hello"},
                         {"type": "event", "item": 1, "title": "Visa appointment", "date": "2026-12-14", "time": "10:30"}]}
            """#
        }
        await ask.ask("follow up on the visa appointment request")
        await ask.settleActions()
        #expect(ask.actions.map(\.kind) == [.reply, .email, .event])
        #expect(ask.actions[0].payload == .reply(body: "Could you confirm a date? See [link]"))
        // The person on the cited mail is known; the planted address is not.
        #expect(ask.actions[1].payload == .email(to: [AskContact(name: "Consular Section", address: "consular@embassy.example")],
                                                 subject: "Visa", body: "Hello"))
        // Three pills on screen, and still nothing has happened anywhere.
        #expect(shell.mail.compose == nil && shell.mail.newCompose == nil && shell.upcoming.quickAdd?.phase == .idle)
        #expect(await nothingLeft())
        #expect(await writer.events.isEmpty)

        ask.perform(ask.actions[0])
        #expect(shell.mail.compose?.itemID == 7 && shell.mail.compose?.ghost?.text.contains("Could you confirm a date? See [link]") == true)
        #expect(shell.mail.compose?.to == ["consular@embassy.example"])
        #expect(await nothingLeft())
    }
}
