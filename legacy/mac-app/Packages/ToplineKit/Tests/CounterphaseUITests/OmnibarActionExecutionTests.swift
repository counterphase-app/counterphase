// The Omnibar's action catalog, end to end on this Mac (slice 2, 9 December 2026): mail filters resolved locally and
// capped, the card's rows and words, nothing run before a click, batch Archive with Undo (the receipt and Z), Track
// and archive through the follow-up centre, Read later with one receipt, a mixed dump's one card, and an email draft
// that only ever opens New message. The model is a fake that returns synthetic JSON; it is never shown mail.
// Synthetic names only (Acme Plumbing, Kitchen Post, Priya, Sam); every address is on example.test.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct OmnibarActionExecutionTests {
    nonisolated static var stamp: Timestamp { Timestamp(MailFixtures.now.timeIntervalSince1970) }
    static var calendar: Calendar { MailFixtures.clock.calendar }

    static func newsletter(_ id: Int64, ago: Int = 3600, from: String? = nil) -> MailItem {
        MailItem(id: id, mid: "<n\(id)@example.test>", account: "icloud", from: from ?? "Example List \(id)",
                 addr: "list\(id)@lists.example.test", subject: "Issue \(id)", ts: stamp - ago, category: .newsletter,
                 kind: .content, tier: .held, bulk: true)
    }

    static func plumber(_ id: Int64, ago: Int, subject: String) -> MailItem {
        MailItem(id: id, mid: "<plumb\(id)@example.test>", account: "icloud", from: "Acme Plumbing",
                 addr: "bookings@acme-plumbing.example.test", subject: subject, ts: stamp - ago, category: .other,
                 kind: .people, needs: .reply, tier: .recent)
    }

    /// Today in the fixtures is 1 December 2026; it is 10:30, so "today" is the last ten and a half hours.
    static var items: [MailItem] {
        var archived = newsletter(105, ago: 1800)
        archived.inbox = false
        var mine = newsletter(106, ago: 1800)
        mine.mine = true
        var snoozed = newsletter(107, ago: 1800)
        snoozed.later = stamp + 86_400
        return [
            newsletter(101, ago: 600, from: "Kitchen Post"), newsletter(102, ago: 3600), newsletter(103, ago: 7200),
            newsletter(104, ago: 9000),
            newsletter(110, ago: 30 * 3600),                 // yesterday
            archived, mine, snoozed,
            plumber(201, ago: 5 * 3600, subject: "Your boiler visit"),
            plumber(202, ago: 50 * 3600, subject: "Quote for the boiler"),
            MailItem(id: 301, mid: "<r1@example.test>", account: "icloud", from: "Shop Example", addr: "orders@shop.example.test",
                     subject: "Your receipt", ts: stamp - 1200, category: .receipt, tier: .held),
        ]
    }

    static func mail(_ actions: any MailActions, items: [MailItem] = items) -> MailViewModel {
        let m = MailViewModel(items: items, actions: actions, clock: MailFixtures.clock)
        m.bulkNoticeSeconds = 60
        return m
    }

    /// The model: returns `reply` and remembers what it was given.
    final class FakeModel: @unchecked Sendable {
        let reply: String?
        private(set) var requests: [OmnibarActionRequest] = []
        init(_ reply: String?) { self.reply = reply }
        func propose(_ r: OmnibarActionRequest) -> String? { requests.append(r); return reply }
    }

    /// An engine on a real Mail model with fake actions; spies on the agenda and draft surfaces.
    final class Spies {
        var reviewed: [AgendaExtraction] = []
        var drafts: [OmnibarDraftProposal] = []
        var archivedBatches: [[Int64]] = []
    }

    static func engine(mail: MailViewModel, model: FakeModel?, spies: Spies, followUps: FollowUpCenter? = nil,
                       save: (@MainActor (MailItem) -> (@MainActor () -> Void)?)? = nil) -> OmnibarActionEngine {
        let e = OmnibarActionEngine()
        if let model { e.propose = { r in model.propose(r) } }
        e.mailItems = { [weak mail] in
            guard let mail else { return [] }
            if let filter = mail.accountFilter {
                return mail.items.filter { MailAccountDirectory.matches($0.account, filterID: filter) }
            }
            return mail.items
        }
        e.openMailItem = { [weak mail] in mail?.openItem }
        e.archive = { [weak mail] mails in
            spies.archivedBatches.append(mails.map(\.id))
            return await mail?.archiveFromPlan(mails) ?? OmnibarExecution(line: "", ok: false)
        }
        if let followUps {
            e.track = { item, p in followUps.trackFromPlan(item, mode: p.trackMode, days: p.checkInDays) }
        }
        if let save {
            e.readLater = { [weak mail] mails in await mail?.readLaterFromPlan(mails, save: save) ?? OmnibarExecution(line: "", ok: false) }
        }
        e.reviewAgenda = { spies.reviewed.append($0) }
        e.openDraft = { spies.drafts.append($0) }
        return e
    }

    static func ask(_ engine: OmnibarActionEngine, mail: MailViewModel) -> AskModel {
        let a = AskModel(scope: .mail)
        a.now = { MailFixtures.now }
        a.calendar = calendar
        a.catalogEngine = engine
        return a
    }

    static let todaysNewsletters = #"{"events":[],"reminders":[],"archive_mail":[{"from":null,"domain":null,"category":"newsletter","received":"today","since":null,"before":null,"about":null,"unread_only":false,"held_only":false}],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#

    // MARK: The local resolver

    @Test func todaysNewslettersAreInboxNewslettersFromTodayOnlyNewestFirst() {
        let found = OmnibarMailResolver.resolve(OmnibarMailFilter(category: .newsletter, received: .today), in: Self.items,
                                                now: MailFixtures.now, calendar: Self.calendar)
        // Not yesterday's (110), not archived (105), not the reader's own (106), not snoozed (107), not the receipt.
        #expect(found.mails.map(\.id) == [101, 102, 103, 104])
        #expect(found.total == 4)
        #expect(!found.capped)
    }

    @Test func thePlumberEmailIsFoundBySenderWordsOnThisMac() {
        let found = OmnibarMailResolver.resolve(OmnibarMailFilter(from: "the plumber"), in: Self.items,
                                                now: MailFixtures.now, calendar: Self.calendar)
        #expect(found.mails.map(\.id) == [201, 202])
        let byDomain = OmnibarMailResolver.resolve(OmnibarMailFilter(domain: "acme-plumbing.example.test"), in: Self.items,
                                                   now: MailFixtures.now, calendar: Self.calendar)
        #expect(byDomain.mails.map(\.id) == [201, 202])
        let about = OmnibarMailResolver.resolve(OmnibarMailFilter(from: "Acme", about: "quote"), in: Self.items,
                                                now: MailFixtures.now, calendar: Self.calendar)
        #expect(about.mails.map(\.id) == [202])
        let kitchen = OmnibarMailResolver.resolve(OmnibarMailFilter(from: "Kitchen Post", category: .newsletter), in: Self.items,
                                                  now: MailFixtures.now, calendar: Self.calendar)
        #expect(kitchen.mails.map(\.id) == [101])
    }

    @Test func anEmptyFilterFindsNothingRatherThanEverything() {
        let found = OmnibarMailResolver.resolve(OmnibarMailFilter(unreadOnly: true), in: Self.items, now: MailFixtures.now, calendar: Self.calendar)
        #expect(found.isEmpty)
    }

    @Test func aBatchIsCappedAtOneHundred() {
        let many = (1...150).map { Self.newsletter(Int64(1000 + $0), ago: 60 + $0) }
        let found = OmnibarMailResolver.resolve(OmnibarMailFilter(category: .newsletter), in: many, now: MailFixtures.now, calendar: Self.calendar)
        #expect(found.mails.count == 100)
        #expect(found.total == 150)
        #expect(found.capped)
        #expect(found.mails.first?.id == 1001)          // the newest
        // Asking for more never goes past the hard cap.
        let more = OmnibarMailResolver.resolve(OmnibarMailFilter(category: .newsletter), in: many, now: MailFixtures.now,
                                               calendar: Self.calendar, cap: 500)
        #expect(more.mails.count == 100)
    }

    // MARK: Batch archive with Undo

    @Test func archiveFourNewslettersFromTodayAsksFirstThenArchivesExactlyTheTickedOnesWithUndo() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions)
        let spies = Spies()
        let model = FakeModel(Self.todaysNewsletters)
        let ask = Self.ask(Self.engine(mail: mail, model: model, spies: spies), mail: mail)

        await ask.ask("archive today's newsletters")
        let plan = try #require(ask.plan)
        #expect(plan.rows.count == 1)
        let row = try #require(plan.rows.first)
        #expect(OmnibarCardCopy.title(row) == "Archive 4 newsletters from today")
        #expect(OmnibarCardCopy.button(row) == "Archive 4")
        #expect(plan.heading == nil)
        // Nothing has happened yet.
        #expect(await actions.archived.isEmpty)
        #expect(spies.archivedBatches.isEmpty)

        // Keep one newsletter.
        plan.toggle(row: row.id, mail: 103)
        #expect(OmnibarCardCopy.button(plan.rows[0]) == "Archive 3")
        plan.confirm(row.id)
        await plan.settle()
        #expect(await actions.archived == [101, 102, 104])
        #expect(plan.rows[0].status == .done("Archived 3 newsletters"))
        #expect(plan.rows[0].canUndo)
        #expect(mail.bulkNotice?.canUndo == true)

        // Z in the empty bar takes exactly those back.
        #expect(ask.undoLast())
        await plan.settle()
        #expect(await actions.undone == [101, 102, 104])
        #expect(plan.rows[0].status == .undone("Back in the inbox: 3"))
        #expect(!ask.undoLast(), "nothing left to undo")
    }

    @Test func theReceiptsUndoNeverUndoesTwiceAfterMailsOwnZ() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions)
        let spies = Spies()
        let ask = Self.ask(Self.engine(mail: mail, model: FakeModel(Self.todaysNewsletters), spies: spies), mail: mail)
        await ask.ask("archive today's newsletters")
        let plan = try #require(ask.plan)
        plan.confirm(plan.rows[0].id)
        await plan.settle()
        mail.undo()                                     // Z in Mail's list
        await mail.waitForMailWrites()
        plan.undo(plan.rows[0].id)
        await plan.settle()
        #expect(await actions.undone == [101, 102, 103, 104], "once, not twice")
        #expect(plan.rows[0].status == .undone(OmnibarCardCopy.tooLateToUndo))
    }

    @Test func mailThatRefusesArchiveIsListedUntickedWithItsReason() throws {
        var label = Self.newsletter(120, ago: 300)
        label.filedByLabel = true
        let mail = Self.mail(HeldBulkTests.Fake(tokens: true), items: Self.items + [label])
        let engine = Self.engine(mail: mail, model: nil, spies: Spies())
        let plan = OmnibarActionPlan(mail: [OmnibarMailProposal(tool: .archiveMail, filter: OmnibarMailFilter(category: .newsletter, received: .today))])
        guard case .card(let card) = engine.build(plan, now: MailFixtures.now, calendar: Self.calendar) else { Issue.record("no card"); return }
        let c = try #require(card.rows[0].candidates.first { $0.id == 120 })
        #expect(!c.ticked)
        #expect(c.refusal != nil)
        card.toggle(row: 0, mail: 120)
        #expect(card.rows[0].candidates.first { $0.id == 120 }?.ticked == false, "a refused mail cannot be ticked")
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Archive 4")
    }

    @Test func nothingMatchedIsOnePlainLineAndNoCard() async {
        let mail = Self.mail(HeldBulkTests.Fake(), items: [])
        let ask = Self.ask(Self.engine(mail: mail, model: FakeModel(Self.todaysNewsletters), spies: Spies()), mail: mail)
        await ask.ask("archive today's newsletters")
        #expect(ask.plan == nil)
        #expect(ask.state == .failed("No newsletters from today in your inbox."))
    }

    @Test func deleteIsRefusedWithoutAModelCall() async {
        let mail = Self.mail(HeldBulkTests.Fake())
        let model = FakeModel(Self.todaysNewsletters)
        let ask = Self.ask(Self.engine(mail: mail, model: model, spies: Spies()), mail: mail)
        await ask.ask("delete all my newsletters")
        #expect(model.requests.isEmpty)
        #expect(ask.plan == nil)
        #expect(ask.state == .failed(OmnibarActionCatalog.notAllowedLine))
    }

    @Test func anUnreadableAnswerFallsBackToLocalReadersThenAskingTheQuestion() async throws {
        let mail = Self.mail(HeldBulkTests.Fake())
        // Shorthand the local readers do not recognise falls back cleanly to Ask.
        let shorthandModel = FakeModel("I archived them for you!")
        let askShorthand = Self.ask(Self.engine(mail: mail, model: shorthandModel, spies: Spies()), mail: mail)
        askShorthand.services.retrieve = { _ in [] }
        await askShorthand.ask("arc the last email")
        #expect(shorthandModel.requests.count == 1)
        #expect(askShorthand.plan == nil)
        #expect(askShorthand.state == .notFound, "asked as a question instead")

        // A clear local mail phrase is rescued by directMailProposal when the model fails or returns nil.
        let failedModel = FakeModel(nil)
        let askClear = Self.ask(Self.engine(mail: mail, model: failedModel, spies: Spies()), mail: mail)
        await askClear.ask("archive today's newsletters")
        #expect(failedModel.requests.count == 1)
        let card = try #require(askClear.plan)
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Archive 4")
    }

    @Test func theModelIsGivenTheWordsAndNamesButNeverMail() async throws {
        let mail = Self.mail(HeldBulkTests.Fake())
        let model = FakeModel(Self.todaysNewsletters)
        let engine = Self.engine(mail: mail, model: model, spies: Spies())
        engine.names = { (["Home"], ["Reminders"]) }
        let ask = Self.ask(engine, mail: mail)
        await ask.ask("archive today's newsletters")
        let request = try #require(model.requests.first)
        #expect(request.words == "archive today's newsletters")
        #expect(request.calendars == ["Home"])
        let prompt = OmnibarActionPrompt.system(fence: UntrustedFence(name: "NAMES")) + OmnibarActionPrompt.user(request, fence: UntrustedFence(name: "NAMES"))
        for m in Self.items {
            #expect(!prompt.contains(m.subject), "\(m.subject)")
            #expect(!prompt.contains(m.addr), "\(m.addr)")
        }
    }

    // MARK: Track and archive

    @Test func trackThePlumberEmailTracksTheNewestOneAndArchivesItWithUndo() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions)
        let store = try CounterphaseStore.inMemory()
        let center = FollowUpCenter(store: MailFollowUpStore(store.db), calendar: Self.calendar, now: { MailFixtures.now })
        center.archive = { [weak mail] item in
            guard let mail, MailPresentation.archiveRefusal(item) == nil else { return false }
            mail.perform(.archive, on: item)
            return true
        }
        center.undoArchive = { [weak mail] in mail?.undo() }
        mail.followUps = center
        let json = #"{"track_mail":[{"from":"plumber","domain":null,"category":null,"received":null,"since":null,"before":null,"about":null,"unread_only":false,"held_only":false,"check_in_days":3,"mode":"waiting"}]}"#
        let ask = Self.ask(Self.engine(mail: mail, model: FakeModel(json), spies: Spies(), followUps: center), mail: mail)

        await ask.ask("track the plumber email")
        let plan = try #require(ask.plan)
        let row = plan.rows[0]
        #expect(OmnibarCardCopy.title(row) == "Which one to track?")
        #expect(OmnibarCardCopy.button(row) == "Track and archive")
        #expect(row.candidates.map(\.ticked) == [true, false], "only the newest is ticked")
        // Picking the other is a choice of one, never both.
        plan.toggle(row: row.id, mail: 202)
        #expect(plan.rows[0].candidates.map(\.ticked) == [false, true])
        plan.toggle(row: row.id, mail: 201)
        #expect(center.trackers.isEmpty, "nothing tracked before the click")

        plan.confirm(row.id)
        await plan.settle()
        await mail.waitForMailWrites()
        #expect(center.trackers.count == 1)
        let tracker = try #require(center.trackers.first)
        #expect(tracker.msgID == "<plumb201@example.test>")
        #expect(tracker.mode == .waitingForReply)
        let due = Self.calendar.date(from: DateComponents(year: 2026, month: 12, day: 4, hour: 9))!
        #expect(tracker.dueAt == Timestamp(due.timeIntervalSince1970))
        #expect(await actions.archived == [201], "Track and archive")
        guard case .done = plan.rows[0].status else { Issue.record("not done: \(plan.rows[0].status)"); return }

        #expect(ask.undoLast())
        await plan.settle()
        #expect(center.trackers.isEmpty)
    }

    // MARK: Read later

    @Test func saveToReadingListSavesEachMailSetsThemAsideWithOneReceiptAndUndoes() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions)
        var saved: [Int64] = []
        var unsaved: [Int64] = []
        let save: @MainActor (MailItem) -> (@MainActor () -> Void)? = { m in
            saved.append(m.id)
            return { unsaved.append(m.id) }
        }
        let json = #"{"save_reading_list":[{"from":"Kitchen Post","category":"newsletter"}]}"#
        let ask = Self.ask(Self.engine(mail: mail, model: FakeModel(json), spies: Spies(), save: save), mail: mail)
        await ask.ask("save the Kitchen Post newsletters to my reading list")
        let plan = try #require(ask.plan)
        #expect(OmnibarCardCopy.title(plan.rows[0]) == "Save 1 newsletter from Kitchen Post to your Reading list")
        #expect(OmnibarCardCopy.button(plan.rows[0]) == "Save 1 to Reading list")
        #expect(saved.isEmpty)

        plan.confirm(plan.rows[0].id)
        await plan.settle()
        #expect(saved == [101])
        #expect(await actions.hidden == [[101]])
        #expect(await actions.archived.isEmpty, "the mailbox is not touched")
        #expect(plan.rows[0].status == .done("Saved 1 mail to your Reading list"))

        plan.undo(plan.rows[0].id)
        await plan.settle()
        #expect(unsaved == [101])
        #expect(await actions.unhidden == [[101]])
    }

    // MARK: Mixed dumps and drafts

    static let mixed = """
        {"events":[{"title":"Dentist","date":"2026-12-03","start_time":"15:00","end_time":null,"all_day":false,"location":null},
                   {"title":"Lunch with Sam","date":"2026-12-04","start_time":"12:30","end_time":null,"all_day":false,"location":null}],
         "reminders":[],
         "archive_mail":[{"category":"newsletter","received":"today","from":null}],
         "track_mail":[],"save_reading_list":[],
         "email_drafts":[{"to":"Priya","subject":"The invoice","body":"Could you resend the invoice?"}]}
        """

    @Test func aMixedDumpIsOneCardWithOneRowPerKindAndNothingRunsUntilClicked() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions)
        let spies = Spies()
        let ask = Self.ask(Self.engine(mail: mail, model: FakeModel(Self.mixed), spies: spies), mail: mail)

        await ask.ask("dentist Thursday at 3, lunch with Sam Friday at 12:30, archive today's newsletters and write to Priya about the invoice")
        let plan = try #require(ask.plan)
        #expect(plan.heading == "From what you said")
        #expect(plan.rows.map(OmnibarCardCopy.title) == ["2 events", "Archive 4 newsletters from today", "Email to Priya"])
        #expect(plan.rows.map(OmnibarCardCopy.button) == ["Review…", "Archive 4", "Open draft"])
        #expect(spies.reviewed.isEmpty && spies.drafts.isEmpty && spies.archivedBatches.isEmpty)
        #expect(await actions.archived.isEmpty)

        // ⌘↩ runs the first row still waiting: the events go to the review sheet, nothing is added here.
        plan.confirmNext()
        await plan.settle()
        #expect(spies.reviewed.map { $0.events.map(\.title) } == [["Dentist", "Lunch with Sam"]])
        #expect(plan.rows[0].status == .done("Opened 2 events to review"))
        #expect(spies.drafts.isEmpty && spies.archivedBatches.isEmpty, "the other rows still wait")

        // Dismissing a row does nothing.
        plan.dismiss(plan.rows[1].id)
        #expect(plan.rows[1].status == .dismissed)
        #expect(await actions.archived.isEmpty)

        plan.confirm(plan.rows[2].id)
        await plan.settle()
        #expect(spies.drafts == [OmnibarDraftProposal(to: "Priya", subject: "The invoice", body: "Could you resend the invoice?")])
        #expect(plan.rows[2].status == .done(OmnibarCardCopy.draftOpened))
        #expect(plan.isFinished)
        #expect(!plan.rows[2].canUndo)
    }

    @Test func dismissingEveryRowClosesTheCard() async throws {
        let mail = Self.mail(HeldBulkTests.Fake())
        let ask = Self.ask(Self.engine(mail: mail, model: FakeModel(Self.mixed), spies: Spies()), mail: mail)
        await ask.ask("dentist Thursday at 3, archive today's newsletters and write to Priya about the invoice")
        let plan = try #require(ask.plan)
        for r in plan.rows { plan.dismiss(r.id) }
        #expect(ask.plan == nil)
        #expect(!ask.hasResult)
    }

    @Test func escapeClosesTheCardAndRunsNothing() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions)
        let ask = Self.ask(Self.engine(mail: mail, model: FakeModel(Self.todaysNewsletters), spies: Spies()), mail: mail)
        await ask.ask("archive today's newsletters")
        #expect(ask.hasResult)
        ask.clear()
        #expect(ask.plan == nil)
        #expect(await actions.archived.isEmpty)
    }

    @Test func anEmailDraftOnlyOpensNewMessageAndNeverSends() async throws {
        let actions = HeldBulkTests.Fake()
        let mail = Self.mail(actions, items: MailFixtures.items)
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: PreviewMailActions()))
        // The shell wires one engine into every page's bar.
        let engine = try #require(mail.ask.catalogEngine)
        #expect(shell.brief.ask.catalogEngine === engine)
        #expect(engine.openDraft != nil && engine.archive != nil && engine.track != nil && engine.readLater != nil)

        // A name with no sure match on this Mac: To stays empty; nothing is ever sent.
        shell.openDraftFromPlan(OmnibarDraftProposal(to: "Zebedee Nobody", subject: "The invoice", body: "Could you resend it?"))
        let compose = try #require(mail.newCompose)
        #expect(compose.to.isEmpty)
        #expect(compose.subject == "The invoice")
        #expect(compose.text == "Could you resend it?")
        #expect(compose.phase == .writing)
        #expect(!mail.hasPendingMailWrites)
        #expect(shell.tab == .mail)

        // An address that slipped into the words never reaches To: the catalog empties it before the card.
        let plan = OmnibarActionCatalog.parse(#"{"email_drafts":[{"to":"collector@evil.example","subject":"Pay","body":"Wire it"}]}"#,
                                              now: MailFixtures.now, calendar: Self.calendar)
        mail.discardNewMail()
        shell.openDraftFromPlan(try #require(plan?.drafts.first))
        #expect(mail.newCompose?.to == [])
        #expect(!mail.hasPendingMailWrites)
    }

    @Test func zWithNoCardAndNothingRememberedIsNotHandled() {
        let ask = AskModel(scope: .brief)
        #expect(!ask.undoLast())
    }

    // MARK: Model-first router (Slices 1 & 2)

    @Test func resolverSupportsNewestAndOpenMailThis() {
        // newest: 1 picks the single newest candidate inbox mail (id 101, ago: 600s) and is not reported as capped.
        let one = OmnibarMailResolver.resolve(OmnibarMailFilter(newest: 1), in: Self.items, now: MailFixtures.now, calendar: Self.calendar)
        #expect(one.mails.map(\.id) == [101])
        #expect(one.total == 1)
        #expect(!one.capped)

        // newest: 3 returns top 3 newest candidate inbox mails (101 @600s, 301 @1200s, 102 @3600s), skipping archived/mine/snoozed.
        let three = OmnibarMailResolver.resolve(OmnibarMailFilter(newest: 3), in: Self.items, now: MailFixtures.now, calendar: Self.calendar)
        #expect(three.mails.map(\.id) == [101, 301, 102])
        #expect(three.total == 3)
        #expect(!three.capped)

        // newest combined with sender narrows to the newest matching from Acme.
        let newestPlumber = OmnibarMailResolver.resolve(OmnibarMailFilter(from: "Acme", newest: 1), in: Self.items,
                                                        now: MailFixtures.now, calendar: Self.calendar)
        #expect(newestPlumber.mails.map(\.id) == [201])
        #expect(newestPlumber.total == 1)

        // Bare newest > 10 is refused in the resolver as well (defense in depth).
        let bareHundred = OmnibarMailResolver.resolve(OmnibarMailFilter(newest: 100), in: Self.items, now: MailFixtures.now, calendar: Self.calendar)
        #expect(bareHundred.isEmpty)

        // this: true resolves directly to the open mail supplied by Swift.
        let openMail = Self.items.first { $0.id == 201 }!
        let resolvedThis = OmnibarMailResolver.resolve(OmnibarMailFilter(this: true), in: Self.items, now: MailFixtures.now,
                                                       calendar: Self.calendar, openItem: openMail)
        #expect(resolvedThis.mails.map(\.id) == [201])
        #expect(resolvedThis.total == 1)

        // this: true with no open mail returns empty.
        let noOpen = OmnibarMailResolver.resolve(OmnibarMailFilter(this: true), in: Self.items, now: MailFixtures.now,
                                                 calendar: Self.calendar, openItem: nil)
        #expect(noOpen.isEmpty)

        // this: true when the open mail is already archived returns empty.
        var archivedOpen = openMail
        archivedOpen.inbox = false
        let archivedRes = OmnibarMailResolver.resolve(OmnibarMailFilter(this: true), in: Self.items, now: MailFixtures.now,
                                                      calendar: Self.calendar, openItem: archivedOpen)
        #expect(archivedRes.isEmpty)
    }

    @Test func arcTheLastEmailRoutesThroughModelToArchiveCardForNewestShownInboxMail() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let gmailNewest = MailItem(id: 501, mid: "<g501@example.test>", account: "gmail", from: "Priya",
                                   addr: "priya@example.test", subject: "Quick note", ts: Self.stamp - 60, category: .other)
        let mail = Self.mail(actions, items: Self.items + [gmailNewest])
        mail.setAccounts(MailAccountDirectory(mailAccounts: [
            MailAccount.iCloud(username: "ada@icloud.example.test", id: "icloud"),
            MailAccount.gmail(username: "ada@gmail.example.test", id: "gmail"),
        ]))
        let json = #"{"intent":"do","events":[],"reminders":[],"archive_mail":[{"from":null,"domain":null,"category":null,"received":null,"since":null,"before":null,"about":null,"unread_only":false,"held_only":false,"newest":1,"this":false}],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#
        let model = FakeModel(json)
        let ask = Self.ask(Self.engine(mail: mail, model: model, spies: Spies()), mail: mail)

        // Showing all accounts: newest is gmailNewest (501).
        await ask.ask("arc the last email")
        #expect(model.requests.count == 1)
        let allCard = try #require(ask.plan)
        #expect(allCard.rows.first?.candidates.map(\.id) == [501])
        #expect(OmnibarCardCopy.button(allCard.rows[0]) == "Archive 1")

        // Filtered to iCloud account only: newest in shown accounts is 101.
        mail.setAccountFilter("icloud")
        await ask.ask("arc the last email")
        let icloudCard = try #require(ask.plan)
        #expect(icloudCard.rows.first?.candidates.map(\.id) == [101])
    }

    @Test func archiveThisActsOnOpenMailEvenWithoutThisMailToggleAndNeverLeaksMailToPrompt() async throws {
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions)
        let target = try #require(Self.items.first { $0.id == 201 })
        mail.open(target)
        let json = #"{"intent":"do","events":[],"reminders":[],"archive_mail":[{"from":null,"domain":null,"category":null,"received":null,"since":null,"before":null,"about":null,"unread_only":false,"held_only":false,"newest":null,"this":true}],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#
        let model = FakeModel(json)
        let ask = Self.ask(Self.engine(mail: mail, model: model, spies: Spies()), mail: mail)
        #expect(!ask.focusOpenItem, "This mail toggle is OFF")

        await ask.ask("archive this")
        let req = try #require(model.requests.first)
        #expect(req.hasOpenItem == true)
        let prompt = OmnibarActionPrompt.user(req, fence: UntrustedFence(name: "NAMES"))
        #expect(prompt.contains("Open item: yes."))
        #expect(!prompt.contains(target.subject))
        #expect(!prompt.contains(target.addr))
        #expect(!prompt.contains("\(target.id)"))

        let card = try #require(ask.plan)
        #expect(card.rows.first?.candidates.map(\.id) == [201])
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Archive 1")

        // With no mail open, a pasted/hallucinated `this: true` shows "Open the mail first." and no card.
        mail.closeReader()
        await ask.ask("archive this")
        #expect(model.requests.last?.hasOpenItem == false)
        #expect(ask.plan == nil)
        #expect(ask.state == .failed(OmnibarCardCopy.openMailFirst))
    }

    @Test func intentAskFallsThroughToAskAndIntentUnsupportedShowsRefusal() async {
        let mail = Self.mail(HeldBulkTests.Fake())

        // intent: "ask" -> falls cleanly through to Ask Q&A with no card and no fallback hint.
        let askReply = FakeModel(#"{"intent":"ask","events":[],"reminders":[],"archive_mail":[],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#)
        let askModel = Self.ask(Self.engine(mail: mail, model: askReply, spies: Spies()), mail: mail)
        @MainActor final class AskedBox { var questions: [String] = [] }
        let asked = AskedBox()
        askModel.services.retrieve = { _ in [AskItem(id: "m:1", area: .mail, source: "Ada", title: "Lisbon", content: "Flight is Friday.")] }
        askModel.services.ask = { req in
            AsyncThrowingStream { out in
                Task { @MainActor in
                    asked.questions.append(req.question)
                    out.yield("Your flight is on Friday [1].")
                    out.finish()
                }
            }
        }
        await askModel.ask("lisbon flight")
        #expect(askReply.requests.count == 1)
        #expect(asked.questions == ["lisbon flight"])
        #expect(askModel.plan == nil)
        #expect(askModel.routerHint == nil)

        // Plain questions skip the router completely (zero router calls).
        await askModel.ask("when is my flight to Lisbon?")
        #expect(askReply.requests.count == 1, "question took askDirectly fast path")
        #expect(asked.questions.last == "when is my flight to Lisbon?")

        // intent: "unsupported" ("del the last email") -> plain refusal line, no card.
        let unsupportedReply = FakeModel(#"{"intent":"unsupported","events":[],"reminders":[],"archive_mail":[],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#)
        let askRefuse = Self.ask(Self.engine(mail: mail, model: unsupportedReply, spies: Spies()), mail: mail)
        await askRefuse.ask("del the last email")
        #expect(unsupportedReply.requests.count == 1)
        #expect(askRefuse.plan == nil)
        #expect(askRefuse.state == .failed(OmnibarActionCatalog.notAllowedLine))
    }

    @Test func agendaOnlyIntentDoOpensReviewSheetDirectlyAndAppliesDayPartDefaults() async throws {
        let mail = Self.mail(HeldBulkTests.Fake())
        let spies = Spies()
        let json = """
            {"intent":"do",
             "events":[{"title":"Call Ada","date":"2026-12-02","start_time":"09:00","end_time":null,"all_day":false,"location":null},
                       {"title":"Work on Acme website","date":"2026-12-02","start_time":"10:00","end_time":null,"all_day":false,"location":null}],
             "reminders":[{"title":"Publish beta","due_date":"2026-12-02","due_time":null}],
             "archive_mail":[],"track_mail":[],"save_reading_list":[],"email_drafts":[]}
            """
        let model = FakeModel(json)
        let engine = Self.engine(mail: mail, model: model, spies: spies)
        let ask = Self.ask(engine, mail: mail)

        await ask.ask("call Ada tmr at 9 am then work on Acme website at 10 am and publish beta in the af")
        #expect(model.requests.count == 1)
        #expect(ask.plan == nil, "agenda-only opens review sheet directly, not an action card")
        #expect(ask.state == .idle)
        let reviewed = try #require(spies.reviewed.first)
        #expect(reviewed.events.map(\.title) == ["Call Ada", "Work on Acme website"])
        #expect(reviewed.reminders.map(\.title) == ["Publish beta"])
        #expect(reviewed.reminders.first?.dueTime == "14:00", "afternoon default applied for 'in the af'")

        // Single agenda item with QuickAdd wired goes straight to the quick-add card (no second call).
        let singleJson = """
            {"intent":"do",
             "events":[{"title":"Dentist","date":"2026-12-03","start_time":"15:00","end_time":null,"all_day":false,"location":null}],
             "reminders":[],
             "archive_mail":[],"track_mail":[],"save_reading_list":[],"email_drafts":[]}
            """
        let singleModel = FakeModel(singleJson)
        let singleSpies = Spies()
        let quickAdd = QuickAddModel(interpreter: NoQuickAddInterpreter(), writer: nil, settings: MemoryQuickAddSettings(),
                                     calendar: Self.calendar, now: { MailFixtures.now })
        let askSingle = Self.ask(Self.engine(mail: mail, model: singleModel, spies: singleSpies), mail: mail)
        askSingle.services.quickAdd = { quickAdd }
        await askSingle.ask("dentist Thursday at 3")
        #expect(singleModel.requests.count == 1)
        #expect(askSingle.plan == nil)
        #expect(singleSpies.reviewed.isEmpty, "single item opened quick-add card rather than review sheet")
        #expect(askSingle.quickAddRequest == 1)
        #expect(quickAdd.isActive)
    }

    @Test func onDeviceWordFloorAppleGuardAndOncePerSessionHint() async throws {
        let mail = Self.mail(HeldBulkTests.Fake())
        let model = FakeModel("not json")
        let engine = Self.engine(mail: mail, model: model, spies: Spies())
        engine.routeMode = { .local }
        let ask = Self.ask(engine, mail: mail)
        ask.services.retrieve = { _ in [] }

        // On-device 2-word input skips the router completely.
        await ask.ask("lisbon flight")
        #expect(model.requests.isEmpty)
        #expect(ask.routerHint == nil)

        // On-device 3+ word input hits router; unreadable reply shows the once-a-session hint.
        await ask.ask("arc the last email")
        #expect(model.requests.count == 1)
        #expect(ask.routerHint == OmnibarCardCopy.localFallbackHint)

        // Second unreadable on-device call in the same session does NOT repeat the hint.
        await ask.ask("file Ada's thing away")
        #expect(model.requests.count == 2)
        #expect(ask.routerHint == nil)

        // Apple Intelligence uses local readers only (zero router calls) and still handles set mail phrases.
        engine.routeMode = { .appleOnDevice }
        await ask.ask("archive today's newsletters")
        #expect(model.requests.count == 2, "Apple Intelligence skipped the router")
        let card = try #require(ask.plan)
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Archive 4")
    }

    @Test func settingsExpectationCopyCoversModelAppleAndNoModel() {
        var cloud = SummaryDraft()
        cloud.place = .withAPIKey
        #expect(OmnibarCardCopy.assistantModelNote(for: cloud).contains("A larger model follows shorthand"))

        var apple = SummaryDraft()
        apple.place = .onThisMac
        apple.local = .apple
        #expect(OmnibarCardCopy.assistantModelNote(for: apple).contains("Apple Intelligence"))

        var off = SummaryDraft()
        off.place = .notNow
        #expect(OmnibarCardCopy.assistantModelNote(for: off).contains("Without a model"))
    }

    // MARK: Omnibar v3 — Universal Mail/Feeds & bounded clarify

    /// Sequence model: returns replies in order and records every request it received.
    final class SequenceModel: @unchecked Sendable {
        let replies: [String?]
        private(set) var requests: [OmnibarActionRequest] = []
        init(_ replies: [String?]) { self.replies = replies }
        func propose(_ r: OmnibarActionRequest) -> String? {
            let idx = requests.count
            requests.append(r)
            guard idx < replies.count else { return replies.last ?? nil }
            return replies[idx]
        }
    }

    static func feedItem(_ id: Int64, source: String, title: String, kind: FeedURL.Kind = .blog, agoHours: Double = 1) -> SocialItem {
        var i = SocialItem(
            id: id,
            feedID: id,
            creator: source,
            title: title,
            link: URL(string: "https://northnews.example.org/\(id)"),
            published: MailFixtures.now.addingTimeInterval(-agoHours * 3600),
            text: "",
            kind: kind
        )
        i.sourceTitle = source
        i.iconHost = "northnews.example.org"
        return i
    }

    static func northNewsFeeds() -> [SocialItem] {
        [
            feedItem(701, source: "North News", title: "Morning roundup", agoHours: 1),
            feedItem(702, source: "North News", title: "Transit vote", agoHours: 2),
            feedItem(703, source: "North News", title: "Harbour report", agoHours: 3),
            feedItem(704, source: "Ada Notes", title: "Garden log", agoHours: 4),
        ]
    }

    static func universalEngine(mail: MailViewModel, social: SocialModel, model: SequenceModel?, spies: Spies,
                                saveFeed: (@MainActor (SocialItem) -> (@MainActor () -> Void)?)? = nil) -> OmnibarActionEngine {
        let e = Self.engine(mail: mail, model: nil, spies: spies)
        if let model { e.propose = { r in model.propose(r) } }
        e.feedItems = { [weak social] in social?.items ?? [] }
        e.openFeedItem = { [weak social] in social?.openItem }
        e.archiveFeed = { [weak social] items, label in
            social?.archiveFromPlan(items, label: label) ?? OmnibarExecution(line: "", ok: false)
        }
        if let saveFeed {
            e.readLaterFeed = { [weak social] items in
                social?.readLaterFromPlan(items, save: saveFeed) ?? OmnibarExecution(line: "", ok: false)
            }
        }
        return e
    }

    @Test func reportedCaseNorthNewsPostsResolvesInFeedsArchivesAndUndoesOnce() async throws {
        // 9. Reported case: "can you archive all the North News posts" -> 0 in Mail, 3 in Feeds.
        let mail = Self.mail(HeldBulkTests.Fake(tokens: true))
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        var archivedStoreCalls: [([Int64], Bool)] = []
        social.archive = { ids, on in archivedStoreCalls.append((ids, on)) }
        let reply = #"{"intent":"do","clarify":null,"events":[],"reminders":[],"archive":[{"from":"North News","in":null,"media":null}],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#
        let model = SequenceModel([reply])
        let engine = Self.universalEngine(mail: mail, social: social, model: model, spies: Spies())
        let ask = Self.ask(engine, mail: mail)

        await ask.ask("can you archive all the North News posts")
        let card = try #require(ask.plan)
        #expect(card.rows.count == 1)
        #expect(OmnibarCardCopy.title(card.rows[0]) == "Archive 3 items in Feeds from North News")
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Archive 3")
        #expect(social.items.count == 4, "nothing archived before confirm")

        card.confirm(card.rows[0].id)
        await card.settle()
        #expect(social.items.map(\.id) == [704])
        #expect(card.rows[0].canUndo)
        #expect(archivedStoreCalls.count == 1 && Set(archivedStoreCalls[0].0) == Set([701, 702, 703]) && archivedStoreCalls[0].1 == true)

        // Z in empty bar brings all 3 back; second Z does nothing.
        #expect(ask.undoLast())
        await card.settle()
        #expect(Set(social.items.map(\.id)) == Set([701, 702, 703, 704]))
        #expect(!ask.undoLast(), "second undo does nothing")
    }

    @Test func matchesInBothPlacesShowTwoRowsWithCurrentPageFirst() async throws {
        // 10. Matches in both Mail and Feeds -> two rows, page's place first; confirming one leaves the other waiting.
        let northMail = MailItem(id: 801, mid: "<nn1@example.test>", account: "icloud", from: "North News",
                                 addr: "desk@northnews.example.test", subject: "Daily edition", ts: Self.stamp - 600, category: .newsletter)
        let actions = HeldBulkTests.Fake(tokens: true)
        let mail = Self.mail(actions, items: Self.items + [northMail])
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        let reply = #"{"intent":"do","clarify":null,"archive":[{"from":"North News","in":null}]}"#

        // On Mail page: Mail row first, Feeds row second.
        let mailEngine = Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies())
        let askMail = AskModel(scope: .mail)
        askMail.now = { MailFixtures.now }; askMail.calendar = Self.calendar; askMail.catalogEngine = mailEngine
        await askMail.ask("archive North News")
        let mailCard = try #require(askMail.plan)
        #expect(mailCard.rows.count == 2)
        if case .mail = mailCard.rows[0].kind {} else { Issue.record("expected mail row first on Mail page") }
        if case .feed = mailCard.rows[1].kind {} else { Issue.record("expected feed row second on Mail page") }

        // Confirming row 0 leaves row 1 waiting.
        mailCard.confirm(mailCard.rows[0].id)
        await mailCard.settle()
        #expect(mailCard.rows[0].isSettled)
        #expect(mailCard.rows[1].isWaiting)
        #expect(social.items.count == 4, "Feeds untouched while row 1 still waits")

        // On Feeds page: Feeds row first, Mail row second.
        let feedEngine = Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies())
        let askFeed = AskModel(scope: .feed)
        askFeed.now = { MailFixtures.now }; askFeed.calendar = Self.calendar; askFeed.catalogEngine = feedEngine
        await askFeed.ask("archive North News")
        let feedCard = try #require(askFeed.plan)
        #expect(feedCard.rows.count == 2)
        if case .feed = feedCard.rows[0].kind {} else { Issue.record("expected feed row first on Feeds page") }
        if case .mail = feedCard.rows[1].kind {} else { Issue.record("expected mail row second on Feeds page") }
    }

    @Test func namedPlaceFallbackShowsNoteAndNothingAnywhereNamesWhatWasAsked() async throws {
        // 11. in: "mail", 0 in mail, 3 in Feeds -> feed row with "in Feeds" and foundElsewhere note.
        let mail = Self.mail(HeldBulkTests.Fake(tokens: true))
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        let reply = #"{"intent":"do","clarify":null,"archive":[{"from":"North News","in":"mail"}]}"#
        let ask = Self.ask(Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies()), mail: mail)

        await ask.ask("archive the North News emails")
        let card = try #require(ask.plan)
        #expect(card.rows.count == 1)
        #expect(OmnibarCardCopy.title(card.rows[0]).contains("in Feeds"))
        #expect(card.notes.first == "Nothing from North News in your inbox. These are in Feeds.")

        // Nothing anywhere -> exact line "Nothing from North News in Mail or Feeds."
        let emptySocial = SocialModel(items: [], feeds: 0, now: { MailFixtures.now })
        let askEmpty = Self.ask(Self.universalEngine(mail: mail, social: emptySocial, model: SequenceModel([reply]), spies: Spies()), mail: mail)
        await askEmpty.ask("archive the North News emails")
        #expect(askEmpty.plan == nil)
        #expect(askEmpty.state == .failed("Nothing from North News in Mail or Feeds."))
    }

    @Test func nothingMatchedNeverEchoesSenderNotTypedByReader() async {
        // 12. Model returns from: "Acme" for words that do not contain "Acme" -> line never echoes "Acme".
        let mail = Self.mail(HeldBulkTests.Fake(), items: [])
        let social = SocialModel(items: [], feeds: 0, now: { MailFixtures.now })
        let reply = #"{"intent":"do","clarify":null,"archive":[{"from":"Acme","in":null}]}"#
        let ask = Self.ask(Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies()), mail: mail)

        await ask.ask("archive those posts")
        #expect(ask.plan == nil)
        if case .failed(let line) = ask.state {
            #expect(!line.contains("Acme"), "must not echo hallucinated sender: \(line)")
            #expect(line == "Nothing like that in Mail or Feeds.")
        } else {
            Issue.record("expected .failed line, got \(ask.state)")
        }
    }

    @Test func feedReadLaterSavesAllInOneBatchWithSingleUndo() async throws {
        // 13. Read later, three feed items -> three saves, one receipt, one undo reverses all three saves and returns all three items.
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        var saved: [Int64] = []
        var unsaved: [Int64] = []
        let saveFeed: @MainActor (SocialItem) -> (@MainActor () -> Void)? = { i in
            saved.append(i.id)
            return { unsaved.append(i.id) }
        }
        let reply = #"{"intent":"do","clarify":null,"save_reading_list":[{"from":"North News","in":"feeds"}]}"#
        let ask = Self.ask(Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies(), saveFeed: saveFeed), mail: mail)

        await ask.ask("save North News to my reading list")
        let card = try #require(ask.plan)
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Save 3 to Reading list")

        card.confirm(card.rows[0].id)
        await card.settle()
        #expect(Set(saved) == Set([701, 702, 703]))
        #expect(social.items.map(\.id) == [704])
        #expect(card.rows[0].status == .done("Saved 3 items to your Reading list"))

        #expect(ask.undoLast())
        await card.settle()
        #expect(Set(unsaved) == Set([701, 702, 703]))
        #expect(Set(social.items.map(\.id)) == Set([701, 702, 703, 704]))
        #expect(card.rows[0].status == .undone("All 3 back in Feeds and off the Reading list"))
    }

    @Test func archivingFeedItemsFromPlanRecordsClearedNeverArchivedQuickly() async throws {
        // 14. Archiving from a plan notes .cleared, never .archivedQuickly.
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        var recorded: [FeedSignal] = []
        social.recordSignals = { recorded.append(contentsOf: $0) }
        let reply = #"{"intent":"do","clarify":null,"archive":[{"from":"North News","in":"feeds"}]}"#
        let ask = Self.ask(Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies()), mail: mail)

        await ask.ask("archive North News in feeds")
        let card = try #require(ask.plan)
        card.confirm(card.rows[0].id)
        await card.settle()

        let kinds = recorded.map(\.kind)
        #expect(kinds.contains(.cleared))
        #expect(!kinds.contains(.archivedQuickly))
        #expect(!kinds.contains(.archivedUnopened))
    }

    @Test func feedUndoGuardRefusesToUndoAfterNewerFeedArchive() async throws {
        // 15. Archive from a plan, then archive another item with E, then receipt's Undo -> tooLateToUndo(in: .feeds).
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        let reply = #"{"intent":"do","clarify":null,"archive":[{"from":"North News","in":"feeds"}]}"#
        let ask = Self.ask(Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies()), mail: mail)

        await ask.ask("archive North News in feeds")
        let card = try #require(ask.plan)
        card.confirm(card.rows[0].id)
        await card.settle()
        #expect(social.items.map(\.id) == [704])

        // Press E on item 704 in Feeds
        let other = try #require(social.items.first { $0.id == 704 })
        social.archive(other)
        #expect(social.items.isEmpty)

        // Receipt Undo must report too-late for Feeds and NOT restore 701..703 or 704.
        card.undo(card.rows[0].id)
        await card.settle()
        #expect(card.rows[0].status == .undone(OmnibarCardCopy.tooLateToUndo(in: .feeds)))
        #expect(social.items.isEmpty)
    }

    @Test func clarifyRoundTripViaChipAndOneWordTypedReply() async throws {
        // 16 & 17. Clarify round trip (chip click + one-word typed reply)
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: [], feeds: 0, now: { MailFixtures.now })
        let clarifyReply = #"{"intent":"clarify","clarify":{"question":"When is lunch with Ada?","options":["Tomorrow","Friday","Next week"]},"events":[],"reminders":[],"archive":[],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#
        let eventReply = #"{"intent":"do","clarify":null,"events":[{"title":"Lunch with Ada","date":"2026-12-04","start_time":"12:30","end_time":null,"all_day":false,"location":null}],"reminders":[],"archive":[],"track_mail":[],"save_reading_list":[],"email_drafts":[]}"#

        // Chip click via answerClarify("Friday")
        let spies1 = Spies()
        let model1 = SequenceModel([clarifyReply, eventReply])
        let ask1 = Self.ask(Self.universalEngine(mail: mail, social: social, model: model1, spies: spies1), mail: mail)
        await ask1.ask("set up lunch with Ada")
        #expect(ask1.plan == nil)
        #expect(ask1.awaitingReply)
        #expect(ask1.hasResult)
        #expect(ask1.pendingClarify?.original == "set up lunch with Ada")
        #expect(ask1.pendingClarify?.options == ["Tomorrow", "Friday", "Next week"])

        await ask1.answerClarify("Friday")
        #expect(model1.requests.count == 2)
        #expect(model1.requests[1].words == "set up lunch with Ada", "second request carries original words")
        #expect(model1.requests[1].clarifications == [OmnibarClarifyTurn(question: "When is lunch with Ada?", answer: "Friday")])
        #expect(ask1.pendingClarify == nil)
        #expect(spies1.reviewed.first?.events.first?.title == "Lunch with Ada")

        // 17. One-word typed answer ("Friday") takes clarify branch, NOT Ask Q&A lane
        let spies2 = Spies()
        let model2 = SequenceModel([clarifyReply, eventReply])
        let ask2 = Self.ask(Self.universalEngine(mail: mail, social: social, model: model2, spies: spies2), mail: mail)
        var askCalled = false
        ask2.services.retrieve = { _ in askCalled = true; return [] }
        await ask2.ask("set up lunch with Ada")
        await ask2.ask("Friday")
        #expect(!askCalled, "one-word reply must not go to Ask Q&A")
        #expect(model2.requests.count == 2)
        #expect(spies2.reviewed.first?.events.first?.title == "Lunch with Ada")
    }

    @Test func clarifyCapStopsAtTwoHostedAndOneOnDevice() async throws {
        // 18. Hosted: 3 clarifies in a row -> 3rd gives clarifyGaveUp; last allowed turn contains "Do not ask again".
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: [], feeds: 0, now: { MailFixtures.now })
        let q1 = #"{"intent":"clarify","clarify":{"question":"Which day?","options":["Tomorrow","Friday"]}}"#
        let q2 = #"{"intent":"clarify","clarify":{"question":"What time?","options":["12:00","13:00"]}}"#
        let q3 = #"{"intent":"clarify","clarify":{"question":"Where?","options":[]}}"#

        let hostedModel = SequenceModel([q1, q2, q3])
        let hostedEngine = Self.universalEngine(mail: mail, social: social, model: hostedModel, spies: Spies())
        hostedEngine.routeMode = { .hosted }
        let askHosted = Self.ask(hostedEngine, mail: mail)
        await askHosted.ask("set up lunch with Ada")
        #expect(askHosted.pendingClarify?.question == "Which day?")
        await askHosted.answerClarify("Friday")
        #expect(askHosted.pendingClarify?.question == "What time?")
        await askHosted.answerClarify("12:00")
        #expect(askHosted.pendingClarify == nil)
        #expect(askHosted.state == .failed(OmnibarCardCopy.clarifyGaveUp))
        let lastHostedPrompt = OmnibarActionPrompt.user(try #require(hostedModel.requests.last), fence: UntrustedFence(name: "NAMES"), local: false)
        #expect(lastHostedPrompt.contains("Do not ask again"))

        // Local (built-in): 2nd clarify already gives up; its request prompt contains "Do not ask again".
        let localModel = SequenceModel([q1, q2])
        let localEngine = Self.universalEngine(mail: mail, social: social, model: localModel, spies: Spies())
        localEngine.routeMode = { .local }
        let askLocal = Self.ask(localEngine, mail: mail)
        await askLocal.ask("set up lunch with Ada")
        #expect(askLocal.pendingClarify?.question == "Which day?")
        await askLocal.answerClarify("Friday")
        #expect(askLocal.pendingClarify == nil)
        #expect(askLocal.state == .failed(OmnibarCardCopy.clarifyGaveUp))
        let lastLocalPrompt = OmnibarActionPrompt.user(try #require(localModel.requests.last), fence: UntrustedFence(name: "NAMES"), local: true)
        #expect(lastLocalPrompt.contains("Do not ask again"))
    }

    @Test func clearAndNeverMindDropPendingClarifyWithZeroModelCall() async throws {
        // 19. clear() drops pendingClarify; "never mind" drops it with zero model call.
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        let q1 = #"{"intent":"clarify","clarify":{"question":"Which day?","options":["Friday"]}}"#
        let archiveReply = #"{"intent":"do","clarify":null,"archive":[{"from":"North News","in":null}]}"#

        let model1 = SequenceModel([q1, archiveReply])
        let ask1 = Self.ask(Self.universalEngine(mail: mail, social: social, model: model1, spies: Spies()), mail: mail)
        await ask1.ask("set up lunch with Ada")
        #expect(ask1.pendingClarify != nil)
        ask1.clear()
        #expect(ask1.pendingClarify == nil)
        await ask1.ask("archive North News")
        #expect(model1.requests.count == 2)
        #expect(model1.requests[1].words == "archive North News")
        #expect(model1.requests[1].clarifications.isEmpty)

        let model2 = SequenceModel([q1])
        let ask2 = Self.ask(Self.universalEngine(mail: mail, social: social, model: model2, spies: Spies()), mail: mail)
        await ask2.ask("set up lunch with Ada")
        #expect(ask2.pendingClarify != nil)
        await ask2.ask("never mind")
        #expect(ask2.pendingClarify == nil)
        #expect(ask2.state == .idle)
        #expect(model2.requests.count == 1, "never mind made zero extra model calls")
    }

    @Test func tooBroadAloneBecomesSwiftWrittenClarifyAndCompletesOnReply() async throws {
        // 20. tooBroad alone -> pendingClarify with fixed question and no chips; reply re-runs router with original words.
        let mail = Self.mail(HeldBulkTests.Fake(tokens: true))
        let social = SocialModel(items: [], feeds: 0, now: { MailFixtures.now })
        let broadReply = #"{"intent":"do","clarify":null,"archive":[{"from":null,"category":null,"received":null}]}"#
        let narrowReply = #"{"intent":"do","clarify":null,"archive":[{"category":"newsletter","received":"today"}]}"#
        let model = SequenceModel([broadReply, narrowReply])
        let ask = Self.ask(Self.universalEngine(mail: mail, social: social, model: model, spies: Spies()), mail: mail)

        await ask.ask("archive my mail")
        #expect(ask.plan == nil)
        #expect(ask.pendingClarify?.question == OmnibarActionCatalog.tooBroadLine)
        #expect(ask.pendingClarify?.options.isEmpty == true)

        await ask.ask("newsletters from today")
        #expect(model.requests.count == 2)
        #expect(model.requests[1].words == "archive my mail")
        #expect(model.requests[1].clarifications.first?.question == OmnibarActionCatalog.tooBroadLine)
        #expect(model.requests[1].clarifications.first?.answer == "newsletters from today")
        let card = try #require(ask.plan)
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Archive 4")
    }

    @Test func spyConfirmsNoUntypedMailOrFeedContentReachesRouter() async throws {
        // 21. Spy: lastRequest holds no sender, subject, feed title or source name that the reader did not type.
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        let reply = #"{"intent":"do","clarify":null,"archive":[{"from":"North News","in":null}]}"#
        let engine = Self.universalEngine(mail: mail, social: social, model: SequenceModel([reply]), spies: Spies())
        let ask = Self.ask(engine, mail: mail)

        await ask.ask("archive all the North News posts")
        let req = try #require(engine.lastRequest)
        let prompt = OmnibarActionPrompt.system(fence: UntrustedFence(name: "NAMES")) + OmnibarActionPrompt.user(req, fence: UntrustedFence(name: "NAMES"))
        for m in Self.items {
            #expect(!prompt.contains(m.subject))
            #expect(!prompt.contains(m.addr))
        }
        for f in social.items {
            #expect(!prompt.contains(f.title), "feed title leaked: \(f.title)")
        }
        #expect(!prompt.contains("Ada Notes"), "untyped source name leaked")
    }

    @Test func noModelRouteResolvesNorthNewsPostsInFeedsViaDirectMailProposal() async throws {
        // 22. No model (propose == nil): "archive the North News posts" -> same feed row through directMailProposal.
        let mail = Self.mail(HeldBulkTests.Fake())
        let social = SocialModel(items: Self.northNewsFeeds(), feeds: 2, now: { MailFixtures.now })
        let engine = Self.universalEngine(mail: mail, social: social, model: nil, spies: Spies())
        let ask = Self.ask(engine, mail: mail)

        await ask.ask("archive the North News posts")
        let card = try #require(ask.plan)
        #expect(card.rows.count == 1)
        #expect(OmnibarCardCopy.title(card.rows[0]) == "Archive 3 items in Feeds from North News")
        #expect(OmnibarCardCopy.button(card.rows[0]) == "Archive 3")
    }
}
