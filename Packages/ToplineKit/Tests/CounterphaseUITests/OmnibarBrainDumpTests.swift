// A brain-dump in a page's bar (9 December 2026; docs/proposals/2026-12-09-omnibar-actions-and-whimsy-fable.md,
// slice 1): several events and reminders said at once open the one review sheet from Mail, Agenda or the Brief,
// defaulting to Quick Add's calendar and list; nothing is written before Add, and Undo takes it all back. A question
// and a single reminder keep their routes. The dump call is given names only, never mail. The "Playful waiting notes"
// switch is indexed and anchored in Settings. Fakes only: no model, no Calendar, no real data; every name is invented.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
import ToplineAI
import ToplineCore
@testable import CounterphaseModels
@testable import CounterphaseUI

private actor DumpWriter: QuickAddWriting {
    var events: [NewEvent] = []
    var reminders: [NewReminder] = []
    var removed: [String] = []
    func calendars() async throws -> [CalendarChoice] { [CalendarChoice(id: "CAL-HOME", title: "Home"), CalendarChoice(id: "CAL-PLANS", title: "Plans")] }
    func reminderLists() async throws -> [ReminderListChoice] {
        [ReminderListChoice(id: "LIST-INBOX", title: "Inbox"), ReminderListChoice(id: "LIST-ERRANDS", title: "Errands")]
    }
    func addEvent(_ event: NewEvent) async throws -> String { events.append(event); return "E\(events.count)" }
    func addReminder(_ reminder: NewReminder) async throws -> String { reminders.append(reminder); return "R\(reminders.count)" }
    func remove(id: String) async throws { removed.append(id) }
}

private struct NoImage: AgendaImageReading {
    func read(_ image: Data, now: Date, timeZone: TimeZone) async -> AgendaImageResult { .nothingFound }
}

/// Answers every dump with `result`, and keeps what it was given.
private final class TextSpy: AgendaTextReading, @unchecked Sendable {
    let result: AgendaTextResult
    private let lock = NSLock()
    private var _seen: [(text: String, context: AgendaTextContext)] = []
    var seen: [(text: String, context: AgendaTextContext)] { lock.withLock { _seen } }
    init(_ result: AgendaTextResult) { self.result = result }
    func read(_ text: String, now: Date, timeZone: TimeZone, context: AgendaTextContext) async -> AgendaTextResult {
        lock.withLock { _seen.append((text, context)) }
        return result
    }
}

@MainActor private final class Questions { var asked: [String] = [] }

private enum Dump {
    // Tuesday 8 December 2026, 10:00 UTC.
    static let now = Date(timeIntervalSince1970: 1_796_724_000)
    static let zone = TimeZone(identifier: "Europe/London")!
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        c.locale = Locale(identifier: "en_GB")
        return c
    }()

    static let words = "dentist Thursday at 3, lunch with Sam on Friday at 12:30, remind me to renew the parking permit, remind me to call Ada before Monday"
    static let found = AgendaExtraction(events: [
        ExtractedEvent(title: "Dentist", date: "2026-12-10", startTime: "15:00", timeZone: "Europe/London"),
        ExtractedEvent(title: "Lunch with Sam", date: "2026-12-11", startTime: "12:30", timeZone: "Europe/London"),
    ], reminders: [
        ExtractedReminder(title: "Renew the parking permit"),
        ExtractedReminder(title: "Call Ada", dueDate: "2026-12-14"),
    ])

    static let invoice = MailItem(id: 51, account: "work", from: "Billing Desk", addr: "billing@supplier.example",
                                  subject: "Invoice 42", ts: Timestamp(now.timeIntervalSince1970 - 86_400), snippet: "Invoice 42 is due on Friday.")

    @MainActor static func shell(text: TextSpy = TextSpy(.extracted(found)), writer: DumpWriter = DumpWriter(),
                                 settings: QuickAddSettings = QuickAddSettings(calendarID: "CAL-PLANS", reminderListID: "LIST-ERRANDS"),
                                 local: LocalCalendarStore? = nil, questions: Questions? = nil) throws -> ShellModel {
        let mail = MailViewModel(items: [invoice], actions: PreviewMailActions(), clock: MailClock(now: now, calendar: calendar))
        mail.searchDebounce = .zero
        let shell = ShellModel(tab: .mail, sideOpen: false, mail: mail, social: SocialModel(items: [], feeds: 0, now: { now }))
        let store = try local ?? LocalCalendarStore(store: CounterphaseStore.inMemory())
        shell.upcoming.quickAdd = QuickAddModel(interpreter: NoQuickAddInterpreter(), writer: writer, settings: MemoryQuickAddSettings(settings),
                                                calendar: calendar, now: { now })
        shell.upcoming.agendaReview = AgendaReviewModel(reader: NoImage(), textReader: text, writer: writer, local: store,
                                                        quickAddSettings: MemoryQuickAddSettings(settings), timeZone: zone, now: { now })
        for ask in shell.actionAsks {
            ask.now = { now }
            ask.calendar = calendar
            ask.services.ask = { request in
                AsyncThrowingStream { out in
                    Task { @MainActor in
                        questions?.asked.append(request.question)
                        out.yield("Nothing about that [1].")
                        out.finish()
                    }
                }
            }
        }
        return shell
    }

    @MainActor static func review(_ shell: ShellModel) throws -> AgendaReviewModel { try #require(shell.upcoming.agendaReview) }
}

@MainActor @Suite struct OmnibarBrainDumpTests {
    // MARK: The bar

    @Test func aDumpInMailsBarStopsFilteringAndShowsReview() async throws {
        let shell = try Dump.shell()
        let mail = shell.mail
        mail.omni.text = "invoice"
        await mail.pending?.value
        #expect(mail.isSearching && mail.searchResults.map(\.id) == [51], "a few words filter at once")
        mail.omni.text = Dump.words
        await mail.pending?.value
        #expect(mail.omni.released && !mail.isSearching, "the filter lets go: the inbox is not filtered to nothing")
        #expect(Omnibar.dump(mail.omni.text) == .agenda)
        #expect(!mail.omni.step(1), "↑ ↓ move the caret in a long text")
        #expect(mail.omni.enter == .ask)
        mail.omni.text = "invoice"
        await mail.pending?.value
        #expect(!mail.omni.released && mail.isSearching, "short again: it filters again")
    }

    @Test func returnAndNewlineKeys() {
        #expect(AskInputField.returnInsertsNewline(shift: true, option: false))
        #expect(AskInputField.returnInsertsNewline(shift: false, option: true), "⌥↩ is what macOS text fields use")
        #expect(!AskInputField.returnInsertsNewline(shift: false, option: false), "↩ and ⌘↩ submit")
        #expect(AskInputField.maxLines == 5)
    }

    // MARK: The sheet, from every page

    @Test func aDumpFromMailOpensTheReviewSheetWithQuickAddsDestinations() async throws {
        let writer = DumpWriter(), questions = Questions(), spy = TextSpy(.extracted(Dump.found))
        let shell = try Dump.shell(text: spy, writer: writer, questions: questions)
        let review = try Dump.review(shell)
        shell.mail.omni.text = Dump.words
        shell.mail.omni.submit()
        await shell.mail.ask.settle()
        await review.settle()

        #expect(review.phase == .review && review.isPresented)
        #expect(review.source == .brainDump(Dump.words))
        #expect(review.title == "Review before adding" && review.readingLine == "Reading that…")
        #expect(review.eventDestination == .calendar("CAL-PLANS"), "the calendar Quick Add uses, not Counterphase-only")
        #expect(review.reminderListID == "LIST-ERRANDS")
        #expect(review.addTitle == "Add 2 events and 2 reminders")
        #expect(questions.asked.isEmpty && shell.mail.ask.state == .idle, "a dump is not asked as a question")
        #expect(shell.upcoming.quickAdd?.isActive == false, "and never opens the single quick-add card")
        #expect(await writer.events.isEmpty, "nothing is written before Add")
        #expect(await writer.reminders.isEmpty)
        // The call sees the words and the names of calendars and lists: never mail.
        let call = try #require(spy.seen.first)
        #expect(call.text == Dump.words)
        #expect(call.context.calendars == ["Home", "Plans"] && call.context.lists == ["Inbox", "Errands"])
    }

    @Test func aDumpFromAgendaAndTheBriefOpensTheSameSheet() async throws {
        let shell = try Dump.shell()
        let review = try Dump.review(shell)
        shell.upcoming.omni.text = Dump.words
        shell.upcoming.omni.submit()
        await shell.upcoming.ask.settle()
        await review.settle()
        #expect(review.phase == .review && review.events.count == 2)
        review.close()
        #expect(!review.isPresented)

        shell.brief.ask.question = "lunch with Sam Friday at 1\nremind me to renew the parking permit"
        shell.brief.ask.submit()
        await shell.brief.ask.settle()
        await review.settle()
        #expect(review.phase == .review && review.source.isBrainDump)
    }

    @Test func addThenUndoLeavesNothingBehind() async throws {
        let writer = DumpWriter()
        let shell = try Dump.shell(writer: writer)
        let review = try Dump.review(shell)
        await review.readDump(Dump.words)
        review.reminders[1].include = false
        await review.approve()
        #expect(await writer.events.map(\.title) == ["Dentist", "Lunch with Sam"])
        #expect(await writer.events.allSatisfy { $0.calendarID == "CAL-PLANS" })
        #expect(await writer.reminders.map(\.title) == ["Renew the parking permit"])
        #expect(await writer.reminders.first?.listID == "LIST-ERRANDS")
        #expect(review.phase == .added("Added 2 events to Plans and 1 reminder to Errands."))
        #expect(review.canUndo)

        await review.undo()
        #expect(await writer.removed == ["E1", "E2", "R1"], "exactly what was added, nothing else")
        #expect(review.phase == .added("Taken back. Nothing was added."))
        #expect(!review.canUndo)
    }

    @Test func reviewPassesDefaultAndOverriddenEventAlertsAndTimedReminderAlarm() async throws {
        let writer = DumpWriter()
        let settings = QuickAddSettings(calendarID: "CAL-PLANS", reminderListID: "LIST-ERRANDS", defaultEventAlert: .minutes(15))
        let shell = try Dump.shell(writer: writer, settings: settings)
        let review = try Dump.review(shell)
        await review.readDump(Dump.words)
        #expect(review.events.map(\.alert) == [.minutes(15), .minutes(15)])
        // Override the second event to explicit None, and give the day-only reminder a 14:00 time/alert.
        review.events[1].alert = .none
        #expect(review.reminders[1].reminder.dueDate == "2026-12-14" && review.reminders[1].reminder.dueTime == nil)
        review.setReminderTime("14:00", at: 1)
        #expect(review.reminders[1].reminder.dueTime == "14:00")
        await review.approve()

        let addedEvents = await writer.events
        #expect(addedEvents.map(\.alert) == [.minutes(15), .none])
        let addedReminders = await writer.reminders
        #expect(addedReminders.count == 2)
        #expect(addedReminders[0].timed == false && addedReminders[0].due == nil)
        #expect(addedReminders[1].timed == true)
        let due = try #require(addedReminders[1].due)
        #expect(QuickAddPrompt.formatter("yyyy-MM-dd HH:mm", Dump.calendar).string(from: due) == "2026-12-14 14:00")
    }

    @Test func undoAlsoTakesBackTheCounterphaseCalendar() async throws {
        let local = LocalCalendarStore(store: try CounterphaseStore.inMemory())
        let shell = try Dump.shell(local: local)
        let review = try Dump.review(shell)
        await review.readDump(Dump.words)
        review.eventDestination = .local
        review.setAllReminders(false)
        await review.approve()
        let window = (Dump.now, Dump.now.addingTimeInterval(14 * 86_400))
        let stored = try local.events(from: window.0, to: window.1)
        #expect(stored.map(\.title) == ["Dentist", "Lunch with Sam"])
        #expect(stored.allSatisfy { $0.sourceNote == "Added from a note" })
        await review.undo()
        #expect(try local.events(from: window.0, to: window.1).isEmpty)
    }

    @Test func aDateInThePastIsUntickedToCheck() async throws {
        let odd = AgendaExtraction(events: [
            ExtractedEvent(title: "Dentist", date: "2026-12-10", startTime: "15:00", timeZone: "Europe/London"),
            ExtractedEvent(title: "Reunion", date: "2019-05-01", timeZone: "Europe/London"),
        ], reminders: [ExtractedReminder(title: "Renew passport", dueDate: "2031-01-01")])
        let shell = try Dump.shell(text: TextSpy(.extracted(odd)))
        let review = try Dump.review(shell)
        await review.readDump("dentist Thursday at 3, reunion May 2019, renew passport in 2031")
        #expect(review.events.map(\.checkDate) == [false, true])
        #expect(review.events.map(\.include) == [true, false])
        #expect(review.reminders.map(\.checkDate) == [true] && review.selectedReminders == 0)
    }

    @Test func withoutAModelTheDumpIsReadOnThisMacAndSaysSo() async throws {
        let shell = try Dump.shell(text: TextSpy(.aiOff))
        let review = try Dump.review(shell)
        await review.readDump("lunch with Sam on Friday at 12:30, remind me to renew the parking permit")
        #expect(review.phase == .review)
        #expect(review.note == "Read without a model; check the dates.")
        #expect(review.events.map(\.event.date) == ["2026-12-11"])
        #expect(review.reminders.count == 1)
    }

    @Test func nothingFoundIsAskedAsAQuestionInstead() async throws {
        let questions = Questions()
        let shell = try Dump.shell(text: TextSpy(.nothingFound), questions: questions)
        let review = try Dump.review(shell)
        shell.mail.omni.text = Dump.words
        shell.mail.omni.submit()
        await shell.mail.ask.settle()
        await review.settle()
        await shell.mail.ask.settle()
        #expect(!review.isPresented)
        #expect(questions.asked == [Dump.words], "asked once, as a question, past the gate")
    }

    @Test func aQuestionAndASingleReminderKeepTheirRoutes() async throws {
        let questions = Questions()
        let spy = TextSpy(.extracted(Dump.found))
        let shell = try Dump.shell(text: spy, questions: questions)
        let review = try Dump.review(shell)
        shell.mail.omni.text = "what does the invoice say about Friday?"
        shell.mail.omni.submit()
        await shell.mail.ask.settle()
        #expect(questions.asked == ["what does the invoice say about Friday?"])

        shell.mail.omni.text = "remind me to call the plumber on Friday"
        shell.mail.omni.submit()
        await shell.mail.ask.settle()
        #expect(shell.upcoming.quickAdd?.isActive == true, "one reminder goes to the quick-add card, as today")
        #expect(!review.isPresented && spy.seen.isEmpty, "the parse call is never made")
    }

    // MARK: The extractor

    @Test func theDumpCallSendsWordsDateAndFencedNamesOnly() async throws {
        let consent = try #require(CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI."))
        let e = try AgendaTextExtractor(model: ConfiguredModel(route: .openAI(model: "gpt-5-mini"), provider: FakeTextModel { request in
            let user = try #require(request.messages.first?.text)
            #expect(user.contains("Tuesday 2026-12-08"))
            #expect(user.contains("Europe/London"))
            #expect(user.contains("Calendars: Home, Plans"))
            #expect(user.contains("<<<UNTRUSTED \(AgendaTextPrompt.fenceName)"))
            #expect(user.contains(Dump.words))
            #expect(!user.contains("Invoice 42"))
            #expect(request.maxTokens == 1500)
            if case .jsonSchema(let s) = request.format { #expect(String(decoding: s, as: UTF8.self) == AgendaTextPrompt.schemaJSON) }
            return ModelResponse(text: #"{"events":[{"title":"Dentist","date":"2026-12-10","start_time":"15:00","end_time":null,"all_day":false,"time_zone":null,"location":null,"call_platform":null,"notes":null}],"reminders":[{"title":"Renew the parking permit","due_date":null,"due_time":null,"notes":null}]}"#,
                                 stopReason: .endTurn, usage: TokenUsage(inputTokens: 300, outputTokens: 80), model: "fake")
        }, consent: consent), database: nil)
        let r = await e.extract(Dump.words, now: Dump.now, timeZone: Dump.zone,
                                context: AgendaTextContext(calendars: ["Home", "Plans", "Home"], lists: ["Errands"]))
        guard case .extracted(let x) = r else { Issue.record("expected a result, got \(r)"); return }
        #expect(x.events.map(\.title) == ["Dentist"] && x.reminders.map(\.title) == ["Renew the parking permit"])
        #expect(await AgendaTextExtractor(model: nil, database: nil).extract(Dump.words, now: Dump.now, timeZone: Dump.zone) == .aiOff)
        #expect(AgendaTextPrompt.cut(String(repeating: "a", count: 3000)).count == 2000)
    }

    @Test func onThisMacTheSchemaIsCompact() throws {
        let m = try ConfiguredModel(route: .llamaCpp(model: "local-test", port: 18087), provider: FakeTextModel { _ in throw ModelError.unsupported("x") }, consent: nil)
        let r = AgendaTextExtractor(model: m, database: nil).request(Dump.words, model: m, now: Dump.now, timeZone: Dump.zone, context: AgendaTextContext())
        #expect(r.maxTokens == 900)
        if case .jsonSchema(let s) = r.format {
            let schema = String(decoding: s, as: UTF8.self)
            #expect(schema == AgendaTextPrompt.compactSchemaJSON && !schema.contains("call_platform"))
        } else {
            Issue.record("expected a schema")
        }
    }

    // MARK: Settings

    @Test func thePlayfulWaitingNotesSwitchIsIndexedAndOnByDefault() {
        let entry = SettingsIndex.entry("models.workingPhrases")
        #expect(entry?.pane == .models && entry?.title == "Playful waiting notes")
        #expect(SettingsIndex.search("playful waiting").first?.entry.id == "models.workingPhrases")
        #expect(SettingsIndex.search("kettle").first?.entry.id == "models.workingPhrases")
        #expect(ModelWorkingPhrase.defaultOn)
    }

    @Test func theWorkingPhraseKnowsWhereTheModelRuns() async {
        let cloud = WorkingPhraseSource.Info(local: false, detail: ModelWorkingPhrase.detail(local: false, provider: "OpenAI", model: "gpt-5-mini"))
        #expect(await WorkingPhraseSource.place(cloud) == .cloud)
        #expect(cloud.detail == "Using OpenAI · gpt-5-mini")
        let server = WorkingPhraseSource.Info(local: true, detail: "Running locally on your Mac")
        #expect(await WorkingPhraseSource.place(server) == .local(cold: false))
        let saved = WorkingPhraseSource.isWarm
        defer { WorkingPhraseSource.isWarm = saved }
        WorkingPhraseSource.isWarm = { false }
        #expect(await WorkingPhraseSource.place(WorkingPhraseSource.Info(local: true, builtIn: true, detail: "")) == .local(cold: true))
        WorkingPhraseSource.isWarm = { true }
        #expect(await WorkingPhraseSource.place(WorkingPhraseSource.Info(local: true, builtIn: true, detail: "")) == .local(cold: false))
        let a = WorkingPhraseSource.nextSeed(now: Dump.now), b = WorkingPhraseSource.nextSeed(now: Dump.now)
        #expect(b == a + 1, "two waits in a row start on different words")
    }
}

private struct FakeTextModel: ModelProvider {
    let id: ProviderID = "fake-text"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let reply: @Sendable (ModelRequest) async throws -> ModelResponse
    init(_ reply: @escaping @Sendable (ModelRequest) async throws -> ModelResponse) { self.reply = reply }
    func complete(_ request: ModelRequest) async throws -> ModelResponse { try await reply(request) }
    func embed(_ texts: [String]) async throws -> [[Float]] { throw ModelError.unsupported("fake") }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
}
