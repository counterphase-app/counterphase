// The one bar at the top of a page, and requests in Ask about this item (8 December 2026).
//   - Mail and Feeds: typing filters at once and asks nothing; ↑ ↓ then ↩ opens a result; ↩ alone asks, and a request
//     ("remind me to…", "write to…") goes to Ask's own routing, which only opens the card or New message.
//   - Ask about this mail / this item: a reminder and an event from an email (titled from it, with its source line),
//     an article emailed to someone (its title, gist and link in New message), a reply drafted from the words.
// Nothing is ever sent or added. Every name and address here is invented.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

private actor OmniWriter: QuickAddWriting {
    var written = 0
    func calendars() async throws -> [CalendarChoice] { [CalendarChoice(id: "cal-home", title: "Home")] }
    func reminderLists() async throws -> [ReminderListChoice] { [ReminderListChoice(id: "list-1", title: "Inbox")] }
    func addEvent(_ event: NewEvent) async throws -> String { written += 1; return "ev" }
    func addReminder(_ reminder: NewReminder) async throws -> String { written += 1; return "rem" }
    func remove(id: String) async throws {}
}

/// Reads a request as a model would: the first key the words contain gives the intent.
private struct OmniInterpreter: QuickAddInterpreting {
    var intents: [(key: String, intent: QuickAddIntent)]
    func interpret(_ text: String, now: Date, calendar: Calendar) async -> QuickAddInterpretation {
        intents.first { text.lowercased().contains($0.key) }.map { .intent($0.intent) } ?? .unavailable
    }
}

@MainActor private final class Asked { var questions: [String] = [] }

private enum Om {
    // Tuesday 8 December 2026, 10:00 UTC.
    static let now = Date(timeIntervalSince1970: 1_796_724_000)
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(secondsFromGMT: 0)!
        c.locale = Locale(identifier: "en_GB")
        return c
    }()
    static func ago(_ days: Double) -> Timestamp { Timestamp(now.addingTimeInterval(-days * 86_400).timeIntervalSince1970) }

    static let invoice = MailItem(id: 51, account: "work", from: "Billing Desk", addr: "billing@supplier.example",
                                  subject: "Invoice 42", ts: ago(1), matters: true, snippet: "Invoice 42 is due on Friday.")
    static let trip = MailItem(id: 52, account: "home", from: "Rowan Vale", addr: "rowan@school.example.org",
                               subject: "Class trip on Friday", ts: ago(2), snippet: "The class visits the museum.")
    static let sam = MailItem(id: 31, from: "Sam Lee", addr: "sam@work.example", subject: "Quarterly figures", ts: ago(3))

    static let feb18 = TaskDay(year: 2027, month: 2, day: 18)!
    static let feb23 = TaskDay(year: 2027, month: 2, day: 23)!
    static let friday = TaskDay(year: 2026, month: 12, day: 11)!
    static let interpreter = OmniInterpreter(intents: [
        ("18 feb", QuickAddIntent(kind: .reminder, title: "", day: feb18, moment: .morning)),
        ("23 feb", QuickAddIntent(kind: .event, title: "", day: feb23, time: ClockTime(hour: 14, minute: 0), place: "School hall")),
        ("read this", QuickAddIntent(kind: .reminder, title: "Read this", day: friday, moment: .morning)),
        ("plumber", QuickAddIntent(kind: .reminder, title: "Call the plumber", day: friday, moment: .morning)),
    ])

    static func article(_ id: Int64 = 7) -> SocialItem {
        var i = SocialItem(id: id, feedID: 1, creator: "Signal & Craft", title: "Typography on small screens",
                           link: URL(string: "https://signalcraft.example.org/type"), published: now.addingTimeInterval(-7200),
                           text: "Line length matters more than size.", kind: .blog, seen: false,
                           gist: "Why line length matters more than size.")
        i.sourceTitle = "Signal & Craft"
        return i
    }
    static func story(_ id: Int64, _ title: String) -> SocialItem {
        var i = SocialItem(id: id, feedID: 2, creator: "Northwind Notes", title: title,
                           link: URL(string: "https://northwind.example.org/\(id)"), published: now.addingTimeInterval(-3600),
                           text: "", kind: .blog, seen: false, gist: "")
        i.sourceTitle = "Northwind Notes"
        return i
    }

    @MainActor static func shell(mail items: [MailItem] = [invoice, trip, sam], feeds: [SocialItem] = [],
                                 actions: PreviewMailActions = PreviewMailActions(), writer: OmniWriter = OmniWriter(),
                                 asked: Asked? = nil) -> ShellModel {
        let mail = MailViewModel(items: items, actions: actions, clock: MailClock(now: now, calendar: calendar))
        mail.replyAutosave = MemoryReplyAutosave()
        mail.searchDebounce = .zero
        let from = [ReplyFromOption(accountID: "home", address: "me@home.example")]
        mail.availableFromOptions = { from }
        mail.replyContext = { item in
            ReplyContext(reply: ([item.addr], []), replyAll: ([item.addr], []), subject: ReplyBuilder.replySubject(item.subject),
                         quote: "", fromOptions: from, defaultFrom: from.first)
        }
        let social = SocialModel(items: feeds, feeds: 2, now: { now })
        let shell = ShellModel(tab: .mail, sideOpen: false, mail: mail, social: social)
        shell.taught.now = { now }
        shell.upcoming.quickAdd = QuickAddModel(interpreter: interpreter, writer: writer, settings: MemoryQuickAddSettings(),
                                                calendar: calendar, now: { now })
        for ask in shell.actionAsks {
            ask.now = { now }
            ask.calendar = calendar
            ask.services.ask = { request in
                AsyncThrowingStream { out in
                    Task { @MainActor in
                        asked?.questions.append(request.question)
                        out.yield("From \(request.items.first?.source ?? "nobody") [1].")
                        out.finish()
                    }
                }
            }
        }
        shell.itemAsk.now = { now }
        shell.itemAsk.services.ask = { request in
            AsyncThrowingStream { out in
                Task { @MainActor in
                    asked?.questions.append(request.question)
                    out.yield("It says so.")
                    out.finish()
                }
            }
        }
        return shell
    }

    @MainActor static func nothingLeft(_ actions: PreviewMailActions, _ writer: OmniWriter) async -> Bool {
        let sends = await actions.sends.count, drafts = await actions.drafts.count
        let newSends = await actions.newSends.count, newDrafts = await actions.newDrafts.count
        let written = await writer.written
        return sends + drafts + newSends + newDrafts + written == 0
    }

    @MainActor static func lastAnswer(_ shell: ShellModel, _ key: String) -> String? {
        if case .answered(let text)? = shell.itemAsk.conversation(key)?.turns.last?.state { return text }
        return nil
    }
}

// MARK: - Mail's bar

@MainActor @Suite struct MailOmnibarTests {
    @Test func typingSearchesAtOnceAndAsksNothing() async {
        let asked = Asked()
        let shell = Om.shell(asked: asked)
        let mail = shell.mail
        mail.omni.text = "invoice"
        await mail.pending?.value
        #expect(mail.isSearching && mail.searchText == "invoice")
        #expect(mail.searchResults.map(\.id) == [51], "the Search box's own results, live")
        #expect(mail.ask.state == .idle && asked.questions.isEmpty, "typing never asks")
        #expect(mail.omni.enter == .ask, "↩ with nothing stepped to asks")

        mail.omni.text = "class trip"
        await mail.pending?.value
        #expect(mail.searchResults.map(\.id) == [52])
    }

    @Test func arrowsStepThroughResultsAndReturnOpensTheOneSteppedTo() async {
        let asked = Asked()
        let shell = Om.shell(asked: asked)
        let mail = shell.mail
        mail.omni.text = "example"
        await mail.pending?.value
        #expect(mail.searchResults.count == 3)
        #expect(mail.omni.step(1), "↓ in the bar")
        #expect(mail.openID == mail.searchResults[0].id && mail.omni.picked)
        #expect(mail.omni.step(1))
        #expect(mail.openID == mail.searchResults[1].id)
        #expect(mail.omni.step(-1))
        #expect(mail.openID == mail.searchResults[0].id)
        #expect(mail.omni.enter == .openPicked)
        mail.omni.submit()
        await mail.ask.settleActions()
        #expect(mail.isSearching && mail.omni.text == "example", "opening keeps the search")
        #expect(mail.ask.state == .idle && asked.questions.isEmpty, "↩ on a result never asks")

        mail.omni.text = "example org"
        #expect(!mail.omni.picked, "typing again forgets the step")
    }

    @Test func returnAsksAndTheSearchGivesWayToTheAnswer() async {
        let asked = Asked()
        let shell = Om.shell(asked: asked)
        let mail = shell.mail
        mail.omni.focused = true
        mail.omni.text = "what does the invoice say?"
        await mail.pending?.value
        mail.omni.submit()
        #expect(mail.omni.text.isEmpty && !mail.isSearching, "the bar empties and the list comes back under the answer")
        #expect(mail.searchFocused, "the keyboard is still in the bar: Mail's single keys stay off")
        await mail.ask.settle()
        #expect(asked.questions == ["what does the invoice say?"])
        #expect(mail.ask.answered != nil)
    }

    @Test func anOperatorSearchOpensItsFirstResultAndNeverAsks() async {
        let asked = Asked()
        let shell = Om.shell(asked: asked)
        let mail = shell.mail
        mail.omni.text = "from:billing"
        await mail.pending?.value
        #expect(mail.searchResults.map(\.id) == [51] && mail.omni.enter == .openFirst)
        mail.omni.submit()
        #expect(mail.openID == 51 && mail.isSearching)
        #expect(mail.ask.state == .idle && asked.questions.isEmpty)
    }

    @Test func aRequestOpensTheCardAndAddsNothing() async {
        let actions = PreviewMailActions(), writer = OmniWriter(), asked = Asked()
        let shell = Om.shell(actions: actions, writer: writer, asked: asked)
        let mail = shell.mail
        let before = mail.ask.quickAddRequest
        mail.omni.text = "remind me to call the plumber on Friday"
        mail.omni.submit()
        await mail.ask.settle()
        await shell.upcoming.quickAdd?.settle()
        #expect(mail.ask.quickAddRequest == before + 1, "the bar shows the quick-add card")
        #expect(shell.upcoming.quickAdd?.phase == .confirming)
        #expect(shell.upcoming.quickAdd?.draft?.title == "Call the plumber")
        #expect(asked.questions.isEmpty, "a request is not a question for the model")
        #expect(await Om.nothingLeft(actions, writer), "nothing is added until Add")
    }

    @Test func anAnswerAskWaitsForIsNotSearched() async {
        let shell = Om.shell(mail: [Om.invoice, Om.sam,
                                    MailItem(id: 32, from: "Sam Lee", addr: "sam.lee@home.example", subject: "Bike ride", ts: Om.ago(4))])
        let mail = shell.mail
        mail.omni.text = "forward the invoice email to Sam"
        mail.omni.submit()
        await mail.ask.settle()
        #expect(mail.ask.awaitingReply && mail.ask.pendingForward?.recipientCandidates.count == 2, "Which recipient did you mean…?")
        mail.omni.text = "2"
        await mail.pending?.value
        #expect(!mail.isSearching, "the answer is not a search")
        #expect(mail.omni.enter == .ask)
        mail.omni.submit()
        await mail.ask.settle()
        #expect(mail.newCompose?.subject == "Fwd: Invoice 42" && mail.newCompose?.to.count == 1)
        #expect(!mail.ask.awaitingReply)
    }

    @Test func escAndTheScopeChipsKeepTheBarInStep() async {
        let shell = Om.shell()
        let mail = shell.mail
        mail.beginSearch()
        #expect(mail.isSearching && mail.omni.focusRequest == 1 && mail.omni.text.isEmpty, "⌘F: Everything, the keyboard in the bar")
        mail.setSearch("in:sent invoice")
        #expect(mail.omni.text == "in:sent invoice", "a scope chip writes into the bar")
        mail.omni.clear()
        #expect(!mail.isSearching && mail.omni.text.isEmpty)
    }
}

// MARK: - Feeds' bar

@MainActor @Suite struct FeedsOmnibarTests {
    static let feeds = [Om.article(), Om.story(8, "Harbour bridge reopens"), Om.story(9, "Harbour ferry timetable")]

    @Test func typingFiltersTheFeedAtOnce() {
        let shell = Om.shell(feeds: Self.feeds)
        let social = shell.social
        social.omni.text = "harbour"
        #expect(social.isSearching && social.searchText == "harbour")
        #expect(Set(social.rows.compactMap { $0.item?.id }) == [8, 9])
        #expect(social.omni.resultCount() == 2)
        #expect(!social.insights.hasConversation && social.assistant.state == .idle, "typing never asks")

        #expect(social.omni.step(1), "↓ in the bar")
        #expect(social.selectedID != nil && social.omni.enter == .openPicked)
        social.omni.clear()
        #expect(!social.isSearching && social.omni.text.isEmpty)
    }

    @Test func aRequestGoesToAsksRoutingAndAQuestionToTheFeedChat() async {
        let actions = PreviewMailActions(), writer = OmniWriter()
        let shell = Om.shell(feeds: Self.feeds, actions: actions, writer: writer)
        let social = shell.social
        social.omni.text = "remind me to call the plumber on Friday"
        #expect(social.omni.enter == .ask)
        social.omni.submit()
        #expect(social.omni.text.isEmpty && !social.isSearching)
        await social.omniTask?.value
        await shell.upcoming.quickAdd?.settle()
        #expect(shell.upcoming.quickAdd?.draft?.title == "Call the plumber", "the quick-add card, for checking")
        #expect(social.assistant.quickAddRequest == 1)
        #expect(!social.insights.hasConversation, "a request never starts a feed chat")
        #expect(await Om.nothingLeft(actions, writer))

        await social.omniAsk("what is new about the harbour?")
        #expect(social.insights.hasConversation && social.insights.exchanges.first?.question == "what is new about the harbour?")
        #expect(social.assistant.state == .idle)
    }

    @Test func writeToSomeoneAsksWhoAndOpensNewMessageForReview() async {
        let actions = PreviewMailActions(), writer = OmniWriter()
        let shell = Om.shell(feeds: Self.feeds, actions: actions, writer: writer)
        let social = shell.social
        await social.omniAsk("write an email to Sam")
        #expect(social.assistant.awaitingReply, "What would you like to say to Sam…?")
        social.omni.text = "the figures look right"
        #expect(!social.isSearching, "the answer does not filter the feed")
        social.omni.submit()
        await social.omniTask?.value
        #expect(shell.mail.newCompose?.to == ["sam@work.example"])
        #expect(await Om.nothingLeft(actions, writer), "New message is open; nothing is sent")
    }
}

// MARK: - Agenda's and the Reading list's bars

@MainActor @Suite struct QuietOmnibarTests {
    @Test func agendaListsMatchesUnderTheBarAndReturnShowsTheOneSteppedTo() {
        let shell = Om.shell()
        let upcoming = shell.upcoming
        var opened: [String] = []
        upcoming.ask.services.open = { opened.append($0.id) }
        upcoming.omniItems = {
            [AskItem(id: "agenda:a", area: .agenda, source: "Home", title: "Dentist check-up", detail: "Thursday 10:00",
                     published: Om.now.addingTimeInterval(2 * 86_400)),
             AskItem(id: "agenda:b", area: .agenda, source: "Home", title: "Dentist follow-up", detail: "Monday 09:00",
                     published: Om.now.addingTimeInterval(6 * 86_400)),
             AskItem(id: "agenda:c", area: .agenda, source: "Work", title: "Budget review", detail: "Friday 14:00",
                     published: Om.now.addingTimeInterval(3 * 86_400))]
        }
        upcoming.omni.text = "dentist"
        #expect(upcoming.omniMatches.map(\.id) == ["agenda:a", "agenda:b"], "soonest first")
        #expect(upcoming.omni.enter == .ask)
        #expect(upcoming.omni.step(1) && upcoming.omni.step(1))
        #expect(upcoming.omniPick == 1 && upcoming.omni.enter == .openPicked)
        upcoming.omni.submit()
        #expect(opened == ["agenda:b"])
        #expect(upcoming.omniMatches.isEmpty && upcoming.omni.text.isEmpty)
    }

    @Test func theReadingListFiltersByEveryWord() {
        let saved = SavedItem(ref: "feed:1:7", kind: .article, title: "Typography on small screens", source: "Signal & Craft", saved: Om.now)
        #expect(ReadingListModel.matches(saved, query: "signal typography"))
        #expect(!ReadingListModel.matches(saved, query: "harbour"))
    }
}

// MARK: - Requests in Ask about this item

@MainActor @Suite struct ItemAskActionsTests {
    @Test func aReminderFromAnEmailIsTitledFromItAndAddsNothing() async {
        let actions = PreviewMailActions(), writer = OmniWriter(), asked = Asked()
        let shell = Om.shell(actions: actions, writer: writer, asked: asked)
        shell.mail.open(Om.trip)
        let subject = KnowledgeSubject.mail(Om.trip)
        shell.itemAsk.ask(subject, text: "add a reminder for 18 Feb")
        await shell.itemAsk.settle(subject.key)
        await shell.upcoming.quickAdd?.settle()

        let draft = shell.upcoming.quickAdd?.draft
        #expect(shell.upcoming.quickAdd?.phase == .confirming, "the card, for checking")
        #expect(draft?.kind == .reminder && draft?.title == "Class trip on Friday", "the email titles it")
        #expect(draft?.notes == "From \u{201C}Class trip on Friday\u{201D}, Rowan Vale")
        #expect(Om.calendar.dateComponents([.year, .month, .day], from: draft?.start ?? Om.now) == DateComponents(year: 2027, month: 2, day: 18))
        #expect(shell.itemAsk.quickAddKey == subject.key, "the card shows on this mail's Ask field")
        #expect(Om.lastAnswer(shell, subject.key) == ShellModel.itemCardReadyText)
        #expect(asked.questions.isEmpty, "the email's text never went to a model for it")
        #expect(await Om.nothingLeft(actions, writer), "nothing is added until Add")
    }

    @Test func anEventFromAnEmailKeepsItsDayTimeAndSource() async {
        let actions = PreviewMailActions(), writer = OmniWriter()
        let shell = Om.shell(actions: actions, writer: writer)
        shell.mail.open(Om.trip)
        let subject = KnowledgeSubject.mail(Om.trip)
        shell.itemAsk.ask(subject, text: "add to calendar on 23 Feb at 14:00")
        await shell.itemAsk.settle(subject.key)
        await shell.upcoming.quickAdd?.settle()

        let draft = shell.upcoming.quickAdd?.draft
        #expect(draft?.kind == .event && draft?.title == "Class trip on Friday")
        #expect(draft?.hasTime == true)
        #expect(Om.calendar.dateComponents([.month, .day, .hour, .minute], from: draft?.start ?? Om.now)
                == DateComponents(month: 2, day: 23, hour: 14, minute: 0))
        #expect(draft?.notes.contains("Rowan Vale") == true)
        #expect(await Om.nothingLeft(actions, writer))
    }

    @Test func anArticleEmailedToSomeoneOpensNewMessageWithItsTitleGistAndLink() async {
        let actions = PreviewMailActions(), writer = OmniWriter(), asked = Asked()
        let shell = Om.shell(feeds: [Om.article()], actions: actions, writer: writer, asked: asked)
        let subject = KnowledgeSubject.feed(Om.article())
        shell.itemAsk.ask(subject, text: "email this to Sam saying worth a read")
        await shell.itemAsk.settle(subject.key)

        let c = shell.mail.newCompose
        #expect(c?.to == ["sam@work.example"], "Sam, found among the people already written to")
        #expect(c?.subject == "Typography on small screens")
        let text = c?.text ?? ""
        #expect(text.hasPrefix("Worth a read\n\nTypography on small screens"))
        #expect(text.contains("Why line length matters more than size."))
        #expect(text.hasSuffix("https://signalcraft.example.org/type"))
        #expect(Om.lastAnswer(shell, subject.key) == ShellModel.shareOpenedText)
        #expect(asked.questions.isEmpty, "no model call: the title, gist and link are put together on this Mac")
        #expect(await Om.nothingLeft(actions, writer), "New message is open; nothing is sent")
    }

    @Test func sendThisWithoutAKnownPersonAsksWhoFirst() async {
        let actions = PreviewMailActions(), writer = OmniWriter()
        let shell = Om.shell(feeds: [Om.article()], actions: actions, writer: writer)
        let subject = KnowledgeSubject.feed(Om.article())
        shell.itemAsk.ask(subject, text: "send this to Alex")
        await shell.itemAsk.settle(subject.key)
        #expect(shell.mail.newCompose == nil)
        #expect(Om.lastAnswer(shell, subject.key)?.contains("address") == true, "no Alex here: Ask asks for the address")
        shell.itemAsk.ask(subject, text: "alex@example.test")
        await shell.itemAsk.settle(subject.key)
        #expect(shell.mail.newCompose?.to == ["alex@example.test"])
        #expect(shell.mail.newCompose?.text.contains("https://signalcraft.example.org/type") == true)
        #expect(shell.itemAsk.pendingForward[subject.key] == nil)
        #expect(await Om.nothingLeft(actions, writer))
    }

    @Test func remindMeToReadThisStandsInTheArticlesTitleAndLink() async {
        let actions = PreviewMailActions(), writer = OmniWriter()
        let shell = Om.shell(feeds: [Om.article()], actions: actions, writer: writer)
        let subject = KnowledgeSubject.feed(Om.article())
        shell.itemAsk.ask(subject, text: "remind me to read this Friday")
        await shell.itemAsk.settle(subject.key)
        await shell.upcoming.quickAdd?.settle()
        let draft = shell.upcoming.quickAdd?.draft
        #expect(draft?.title == "Read: Typography on small screens")
        #expect(draft?.notes == "From \u{201C}Typography on small screens\u{201D}, Signal & Craft\nhttps://signalcraft.example.org/type")
        #expect(await Om.nothingLeft(actions, writer))
    }

    @Test func aReplyToTheOpenMailOpensTheReplyBoxWithTheWords() async {
        let actions = PreviewMailActions(), writer = OmniWriter(), asked = Asked()
        let shell = Om.shell(actions: actions, writer: writer, asked: asked)
        var drafted: [String] = []
        shell.mail.draftReply = { _, ask in
            drafted.append(ask.instruction ?? "")
            return .proposal("Tuesday works for me.")
        }
        shell.mail.open(Om.trip)
        let subject = KnowledgeSubject.mail(Om.trip)
        shell.itemAsk.ask(subject, text: "reply saying Tuesday works")
        await shell.itemAsk.settle(subject.key)
        await shell.mail.pending?.value
        #expect(shell.mail.compose?.itemID == 52, "the reply box, on this mail")
        #expect(drafted == ["Tuesday works"], "drafted from the words, as “Other…” does")
        #expect(Om.lastAnswer(shell, subject.key) == ShellModel.itemReplyReadyText)
        #expect(asked.questions.isEmpty)
        #expect(await Om.nothingLeft(actions, writer), "nothing is sent")
    }

    @Test func questionsStillGoToTheModelAndForwardStillForwards() async {
        let actions = PreviewMailActions(), writer = OmniWriter(), asked = Asked()
        let shell = Om.shell(actions: actions, writer: writer, asked: asked)
        shell.mail.open(Om.invoice)
        let subject = KnowledgeSubject.mail(Om.invoice)
        shell.itemAsk.ask(subject, text: "When is it due?")
        await shell.itemAsk.settle(subject.key)
        #expect(asked.questions == ["When is it due?"] && Om.lastAnswer(shell, subject.key) == "It says so.")

        shell.itemAsk.ask(subject, text: "forward to sam@work.example")
        await shell.itemAsk.settle(subject.key)
        #expect(shell.mail.newCompose?.subject == "Fwd: Invoice 42" && shell.mail.newCompose?.to == ["sam@work.example"])
        #expect(asked.questions.count == 1)
        #expect(await Om.nothingLeft(actions, writer))
    }

    @Test func writeToSomeoneFromAnItemAsksInTheConversation() async {
        let actions = PreviewMailActions(), writer = OmniWriter()
        let shell = Om.shell(feeds: [Om.article()], actions: actions, writer: writer)
        let subject = KnowledgeSubject.feed(Om.article())
        shell.itemAsk.ask(subject, text: "write an email to Sam")
        await shell.itemAsk.settle(subject.key)
        #expect(shell.itemAsk.awaitingAction.contains(subject.key))
        #expect(Om.lastAnswer(shell, subject.key)?.contains("What would you like to say to Sam") == true)
        shell.itemAsk.ask(subject, text: "the type article is worth ten minutes")
        await shell.itemAsk.settle(subject.key)
        #expect(shell.mail.newCompose?.to == ["sam@work.example"])
        #expect(!shell.itemAsk.awaitingAction.contains(subject.key))
        #expect(await Om.nothingLeft(actions, writer))
    }
}
