// The side panel's sections (owner's decision, 3 December 2026): Needs a hand's classes (needs you, self-healing,
// degraded), one cause one card, the all-clear line, the coral dot; Spending's amounts and totals per week, month and
// currency; Someday's grouping, completion and "Give it a day"; the list choice on quick add's card; the quick notes
// store; the sections' preferences. Synthetic data only; no window, no network, never the real Reminders.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineCore
@testable import CounterphaseUI

private let now = MailFixtures.now          // Tuesday 1 December 2026, 10:30 in London

private func inputs(_ change: (inout HealthInputs) -> Void = { _ in }) -> HealthInputs {
    var i = HealthInputs(now: now)
    i.timeZone = MailFixtures.clock.calendar.timeZone
    i.mail = [MailAccountHealth(id: "icloud", name: "iCloud", lastSynced: now.addingTimeInterval(-600))]
    i.assistant = "Anthropic"
    change(&i)
    return i
}

@MainActor @Suite struct NeedsAHandTests {
    /// 6 December 2026: Outlook (OAuth, no app password) showed "Outlook mail stopped … an app password may have changed"
    /// after a single refused sign-in that the next sync, 30 seconds later, got past. A refusal must last first, and the
    /// card must not talk about an app password.
    @Test func aRefusedOAuthSignInIsACardOnlyWhenItLasts() {
        func refused(_ n: Int) -> HealthReport {
            HealthReport.build(inputs {
                $0.mail = [MailAccountHealth(id: "outlook", name: "Outlook", failures: n, failingSince: now,
                                             lastError: "unauthorised(\"IMAP authentication failed.\")",
                                             lastSynced: now.addingTimeInterval(-600), oauth: true)]
            })
        }
        #expect(refused(1).issues.isEmpty && !refused(1).needsHand, "one refusal heals itself on the next sync")
        #expect(refused(HealthReport.oauthRefusalsBeforeCard - 1).issues.isEmpty)
        let lasting = refused(HealthReport.oauthRefusalsBeforeCard)
        #expect(lasting.issues.map(\.id) == ["mail.login:outlook"])
        let card = lasting.issues[0]
        #expect(card.title == "Outlook mail stopped" && !card.why.contains("password"), "OAuth has no app password")
        #expect(card.actions.map(\.label) == ["Sign in again", "Try again"])
    }

    @Test func aRefusedPasswordIsACardAtOnce() {
        let r = HealthReport.build(inputs { $0.mail[0].failures = 1; $0.mail[0].failingSince = now; $0.mail[0].lastError = "unauthorised(\"IMAP authentication failed.\")" })
        #expect(r.issues.map(\.id) == ["mail.login:icloud"])
        let card = r.issues[0]
        #expect(card.kind == .needsYou && card.title == "iCloud mail stopped")
        #expect(card.why.hasPrefix("No new mail since 10:20."))
        #expect(card.actions.map(\.label) == ["Sign in again", "Try again"] && card.actions[0].fix == .settings(.accounts))
        #expect(card.evidence.contains("1 failed sync in a row"), "evidence is for the hover")
        #expect(r.needsHand)
    }

    @Test func aMissingPasswordIsACard() {
        let r = HealthReport.build(inputs { $0.mail[0].failures = 1; $0.mail[0].lastError = "no app password in the Keychain" })
        #expect(r.issues.map(\.id) == ["mail.password:icloud"])
    }

    @Test func aConnectionFailureHealsUntilItLasts() {
        func with(_ n: Int, since minutes: Double) -> HealthReport {
            HealthReport.build(inputs { $0.mail[0].failures = n; $0.mail[0].failingSince = now.addingTimeInterval(-minutes * 60); $0.mail[0].lastError = "connection reset" })
        }
        #expect(with(1, since: 1).issues.isEmpty, "self-healing: the scheduler tries again")
        #expect(with(2, since: 20).issues.isEmpty)
        #expect(with(3, since: 20).issues.map(\.id) == ["mail.connection:icloud"], "three syncs in a row")
        #expect(with(2, since: 31).issues.map(\.id) == ["mail.connection:icloud"], "or half an hour")
    }

    @Test func offlineIsOneLineNotACardPerSource() {
        let r = HealthReport.build(inputs {
            $0.offline = true
            $0.mail = [MailAccountHealth(id: "a", name: "iCloud", failures: 5, failingSince: now.addingTimeInterval(-7200), lastError: "timed out"),
                       MailAccountHealth(id: "b", name: "Gmail", failures: 5, failingSince: now.addingTimeInterval(-7200), lastError: "timed out")]
            $0.assistantFailure = .offline
            $0.agents = [AgentHealth(id: "hermes", name: "Hermes", ok: false, checked: now)]
        })
        #expect(r.offline && r.issues.isEmpty && !r.needsHand)
    }

    @Test func aBusySyncIsNeverAProblem() {
        let r = HealthReport.build(inputs { $0.mail[0].failures = 4; $0.mail[0].lastError = MailSyncError.busy.description })
        #expect(r.issues.isEmpty)
    }

    @Test func theAssistantIsOneCardWhateverFailsOnIt() {
        // the route problem and a stored request failure about the same key: one card
        let r = HealthReport.build(inputs {
            $0.summaryError = "last request failed: http(status: 401, message: \"invalid x-api-key\")"
            $0.assistantFailure = .keyRefused
        })
        #expect(r.issues.map(\.id) == ["assistant.key"])
        #expect(r.issues[0].title == "Anthropic refused the key" && r.issues[0].evidence.contains("401"))
    }

    @Test func summaryErrorAloneIsSurfaced() {
        let credit = HealthReport.build(inputs { $0.summaryError = "last request failed: http(status: 400, message: \"Your credit balance is too low\")" })
        #expect(credit.issues.map(\.id) == ["assistant.credit"] && credit.issues[0].kind == .needsYou)
        let other = HealthReport.build(inputs { $0.summaryError = "last request failed: decoding(\"bad json\")" })
        #expect(other.issues.map(\.id) == ["assistant.failed"] && other.issues[0].kind == .degraded, "unknown: degraded, with Try again")
        #expect(other.issues[0].actions.first?.fix == .retrySummaries)
        let limited = HealthReport.build(inputs { $0.summaryError = "last request failed: rateLimited(retryAfter: nil)" })
        #expect(limited.issues.isEmpty)
    }

    @Test func typedFailuresClassify() {
        #expect(AssistantFailure(ModelError.http(status: 401, message: "x")) == .keyRefused)
        #expect(AssistantFailure(ModelError.http(status: 429, message: "insufficient_quota")) == .noCredit)
        #expect(AssistantFailure(ModelError.http(status: 400, message: "Your credit balance is too low")) == .noCredit)
        #expect(AssistantFailure(ModelError.http(status: 503, message: "overloaded")).selfHealing)
        #expect(AssistantFailure(ModelError.rateLimited(retryAfter: 2)).selfHealing)
        #expect(AssistantFailure(ModelError.missingAPIKey) == .keyMissing)
        #expect(AssistantFailure(URLError(.notConnectedToInternet)) == .offline)
        #expect(AssistantFailure(ModelRouteError.consentRequired(host: "llm.example.test")) == .consent("llm.example.test"))
    }

    @Test func nothingSetUpNeverGetsACard() {
        var i = HealthInputs(now: now)
        i.summaryError = "last request failed: http(status: 401, message: \"x\")"    // no assistant set up
        i.reminders = .notDetermined
        i.calendar = .notDetermined
        let r = HealthReport.build(i)
        #expect(r.issues.isEmpty && r.connections.isEmpty)
    }

    @Test func degradedComesAfterNeedsYou() {
        let r = HealthReport.build(inputs {
            $0.sorter = ModelChip(classifier: "GLiNER", summaries: "Anthropic", state: .needsDownload)
            $0.reminders = .denied
        })
        #expect(r.issues.map(\.id) == ["permission.reminders"], "not downloading the sorting model is a choice: no card")
        let sorting = r.connections.first { $0.id == "sorter" }
        #expect(sorting?.state == .waiting && sorting?.detail.contains("not downloaded") == true)
        let failed = HealthReport.build(inputs { $0.sorter = ModelChip(classifier: "GLiNER", summaries: "x", state: .failed("checksum")) })
        #expect(failed.issues.first?.kind == .needsYou && failed.issues.first?.actions.first?.fix == .downloadSorter)
    }

    @Test func anOnDeviceModelPutOffOrFailedIsACard() {
        func report(_ wait: OnDeviceWait) -> HealthReport {
            HealthReport.build(inputs {
                $0.assistant = "The assistant"
                $0.assistantRouteProblem = nil      // the runtime raises none while the on-device model is "preparing"
                $0.onDevice = wait
            })
        }
        // "Download later": your choice, so a quiet card (no dot) with the download one click away.
        let later = report(.notDownloaded)
        #expect(later.issues.map(\.id) == ["assistant.ondevice"] && !later.needsHand)
        #expect(later.issues[0].title == "Summaries are waiting" && later.issues[0].kind == .degraded)
        #expect(later.issues[0].actions.map(\.label) == ["Download", "Models"] && later.issues[0].actions[0].fix == .downloadAssistant)
        #expect(later.connections.first { $0.id == "assistant" }?.state == .waiting)

        let paused = report(.paused)
        #expect(paused.issues[0].title == "Model download paused" && paused.issues[0].actions[0].label == "Resume" && !paused.needsHand)

        // A failed download needs you, and says why in the download's own plain words.
        let why = ModelDownloadError.diskFull(needed: 1_900_000_000).message
        let failed = report(.failed(why))
        #expect(failed.needsHand && failed.issues[0].kind == .needsYou && failed.issues[0].title == "The built-in model did not download")
        #expect(failed.issues[0].why.hasPrefix("This Mac ran out of space during the download.") && failed.issues[0].actions[0].label == "Try again")
        #expect(failed.connections.first { $0.id == "assistant" }?.state == .attention)

        let off = report(.appleOff)
        #expect(off.issues[0].title == "Apple Intelligence is off" && off.issues[0].actions[0].fix == .systemSettings(AppleModelStatus.settingsURL))

        // One card for the assistant, whatever else failed on it; none while the model is on its way by itself.
        let both = HealthReport.build(inputs { $0.onDevice = .notDownloaded; $0.summaryError = "last request failed: http(status: 401, message: \"x\")" })
        #expect(both.issues.map(\.id) == ["assistant.ondevice"])
        #expect(HealthReport.build(inputs { $0.assistant = "The assistant" }).issues.isEmpty)
    }

    @Test func theShellRaisesTheOnDeviceCardOnlyWhileNothingCanRun() {
        let shell = ShellModel(mail: MailViewModel(items: [], actions: PreviewMailActions()))
        var wait: OnDeviceWait? = .notDownloaded
        var downloads = 0
        shell.extras.onDeviceWait = { wait }
        shell.extras.downloadOnDevice = { downloads += 1 }
        shell.extras.runtimeHealth.assistant = "The assistant"
        #expect(shell.healthInputs().onDevice == nil, "the assistant has something to run: the shared state is not asked")

        shell.mail.assistantPreparing = true
        #expect(shell.healthInputs().onDevice == .notDownloaded)
        #expect(shell.extras.report.issues.map(\.id) == ["assistant.ondevice"])
        shell.perform(.downloadAssistant)
        #expect(downloads == 1, "the card's Download starts the built-in model's download")

        wait = nil      // now downloading: on its way by itself
        #expect(shell.extras.report.issues.isEmpty)
    }

    @Test func allWellIsOneQuietLineWithTheConnectionsBehindIt() {
        let r = HealthReport.build(inputs {
            $0.feeds = 38
            $0.reminders = .granted
            $0.calendar = .granted
            $0.sorter = ModelChip(classifier: "GLiNER", summaries: "Anthropic", state: .ready)
            $0.agents = [AgentHealth(id: "hermes", name: "Hermes", ok: true, checked: now)]
        })
        #expect(r.issues.isEmpty && !r.offline && !r.needsHand)
        #expect(r.connections.map(\.name) == ["Mail", "Feeds", "Assistant", "Sorting", "Reminders", "Calendar", "Agents"])
        #expect(r.connections.allSatisfy { $0.state == .ok })
        #expect(r.connections[0].detail == "1 account · 10:20" && r.connections[1].detail == "38 feeds")
    }

    @Test func anAgentThatFailedItsCheckIsACard() {
        let r = HealthReport.build(inputs { $0.agents = [AgentHealth(id: "hermes", name: "Hermes", ok: false, checked: now)] })
        #expect(r.issues.map(\.id) == ["agent:hermes"] && r.issues[0].actions[0].fix == .settings(.agents))
        #expect(r.connections.first { $0.id == "agents" }?.state == .attention)
    }

    @Test func theCoralDotShowsOnlyWhileClosedAndOn() {
        let s = ShellModel.fixtures()
        s.extras.runtimeHealth.mail = [MailAccountHealth(id: "icloud", name: "iCloud", failures: 1, lastError: "no app password in the Keychain")]
        s.sideOpen = false
        #expect(s.extras.needsHand && s.showsNeedsHandDot)
        #expect(s.rightButtonHelp == "Show the side panel: something needs a hand (])")
        s.toggleTracking()
        #expect(s.showsSidePanel && !s.showsNeedsHandDot, "no dot while the panel is open")
        s.toggleTracking()
        s.extras.setShown(.needsAHand, false)
        #expect(!s.showsNeedsHandDot, "the section switched off: no dot")
    }

    @Test func fixesGoWhereTheySay() {
        let s = ShellModel.fixtures()
        var panes: [SettingsPane] = [], opened: [URL] = [], synced = 0
        s.openSettings = { panes.append($0) }
        s.openURL = { opened.append($0) }
        s.syncNow = { synced += 1 }
        s.extras.perform(.settings(.models))
        s.extras.perform(.syncNow)
        s.extras.perform(.systemSettings(HealthReport.remindersPrivacy))
        #expect(panes == [.models] && synced == 1 && opened == [HealthReport.remindersPrivacy])
    }

    @Test func connectionsFoldWhenThePanelCloses() {
        let s = ShellModel.fixtures()
        s.sideOpen = true
        s.extras.connectionsOpen = true
        s.toggleTracking()
        #expect(!s.extras.connectionsOpen)
    }

    @Test func mailFailureTexts() {
        #expect(MailFailure.classify("unauthorised(\"IMAP authentication failed.\")") == .loginRefused)
        #expect(MailFailure.classify("NO [AUTHENTICATIONFAILED] Invalid credentials") == .loginRefused)
        #expect(MailFailure.classify("no app password in the Keychain") == .passwordMissing)
        #expect(MailFailure.classify("a sync of this account is already running") == .busy)
        #expect(MailFailure.classify("The network connection was lost.") == .connection)
    }

    /// The sidebar's foot and onboarding's Ready step never show a Swift error's printed form.
    @Test func aSyncErrorIsShownInPlainWords() {
        #expect(MailFailure.plain("icloud: unauthorised(\"IMAP authentication failed.\")") == "icloud: the server refused the login")
        #expect(MailFailure.plain("gmail [Gmail]/All Mail: transient(\"The connection to the mail service closed or timed out.\")")
                == "gmail [Gmail]/All Mail: the mail server did not answer")
        #expect(MailFailure.plain("icloud: no app password in the Keychain") == "icloud: no app password in the Keychain", "plain text stays")
        // The plain words still say what kind of failure it is.
        #expect(MailFailure.classify(MailFailure.plain("unauthorised(\"IMAP authentication failed.\")")) == .loginRefused)
    }
}

@Suite struct SpendingTests {
    let london = MailFixtures.clock.calendar

    func mail(_ id: Int64, _ subject: String, _ text: String, daysAgo: Double, category: String = "receipt", from: String = "Shop",
              addr: String = "orders@shop.example.com") -> TrackerMail {
        TrackerMail(id: id, fromName: from, fromAddr: addr, subject: subject, snippet: String(text.prefix(80)),
                    ts: Timestamp(now.timeIntervalSince1970 - daysAgo * 86_400), text: text, category: category)
    }

    @Test func amountsInTheUsualShapes() {
        func a(_ text: String, receipt: Bool = true) -> OrderAmount? { OrderSpending.amount(subject: "Your order", text: text, receipt: receipt) }
        #expect(a("Subtotal: £40.00\nDelivery: £5.99\nOrder total: £45.99") == OrderAmount(minor: 4599, currency: "GBP"))
        #expect(a("Sous-total 10,00 €\nTotal TTC : 12,50 €") == OrderAmount(minor: 1250, currency: "EUR"))
        #expect(a("Grand Total US$1,234.50") == OrderAmount(minor: 123_450, currency: "USD"))
        #expect(a("Gesamtbetrag: 1.234,56 EUR") == OrderAmount(minor: 123_456, currency: "EUR"))
        #expect(a("Total CHF 30.-")?.currency == "CHF")
        #expect(a("Subtotal £40.00 and nothing else", receipt: false) == nil, "a subtotal is never the total")
        #expect(a("Thanks for shopping. You paid £9.50 today.") == OrderAmount(minor: 950, currency: "GBP"))
        #expect(a("Items: £3.00, £4.00", receipt: true) == nil, "two unlabelled amounts: not sure, not counted")
        #expect(OrderSpending.format(123_450, currency: "GBP") == "£1,234.50")
    }

    @Test func oneAmountPerOrderAndNoRefunds() {
        let orders = OrderSpending.orders([
            mail(1, "Order HG-20417 confirmed", "Thank you for your order HG-20417. Order total: £45.99", daysAgo: 3),
            mail(2, "Order HG-20417 has shipped", "Your order HG-20417 is on its way. Order total: £45.99", daysAgo: 2, category: "delivery"),
            mail(3, "Your refund for order TR-1102", "We have refunded £12.00", daysAgo: 1),
            mail(4, "Your parcel is on its way", "Tracking number 123. Total £99.00", daysAgo: 1, category: "delivery"),
            mail(5, "Receipt from Café", "Total €4,20", daysAgo: 0.5, from: "Café", addr: "receipts@cafe.example.com"),
        ])
        #expect(orders.map(\.msgId) == [1, 5], "the shipping mail repeats the order; refunds and non-order delivery mail are left out")
        #expect(orders[1].merchant == "Café" && orders[1].amount == OrderAmount(minor: 420, currency: "EUR"))
    }

    @Test func totalsByWeekMonthAndCurrency() {
        // Tuesday 1 December: the week began Monday 30 November (in November), the month today.
        let orders = OrderSpending.orders([
            mail(1, "Order A-11111 confirmed", "Order total: £10.00", daysAgo: 0.2),
            mail(2, "Order B-22222 confirmed", "Order total: £5.50", daysAgo: 0.1, addr: "x@b.example.com"),
            mail(3, "Order C-33333 confirmed", "Order total: €20.00", daysAgo: 0.05, addr: "x@c.example.com"),
            mail(4, "Order D-44444 confirmed", "Order total: £100.00", daysAgo: 1, addr: "x@d.example.com"),        // Monday 30 Nov
            mail(5, "Order E-55555 confirmed", "Order total: £7.00", daysAgo: 9, addr: "x@e.example.com"),         // last week
        ])
        let t = OrderSpending.totals(orders, now: now, calendar: london)
        #expect(t.week.totals == ["GBP": 11_550, "EUR": 2000])
        #expect(t.month.totals == ["GBP": 1550, "EUR": 2000], "Monday was still November")
        #expect(t.week.text == "£115.50 · €20.00")
        #expect(t.month.orders.map(\.msgId) == [3, 2, 1], "newest first")
        #expect(OrderSpending.since(now: now, calendar: london) < now.addingTimeInterval(-86_400), "reads from the week's start")
    }

    @Test func cachedAmountsAreNotReadAgain() {
        var stored: [Int64: OrderAmount?] = [:]
        let m = [mail(1, "Order A-11111 confirmed", "Order total: £10.00", daysAgo: 0.2)]
        _ = OrderSpending.orders(m, cache: { stored[$0] }, store: { stored[$0] = $1 })
        #expect(stored[1] == .some(OrderAmount(minor: 1000, currency: "GBP")))
        var blank = m
        blank[0].text = ""            // only the cache can answer now
        #expect(OrderSpending.orders(blank, cache: { stored[$0] }, store: { _, _ in }).first?.amount.minor == 1000)
    }

    @Test @MainActor func theModelSumsWhatTheRuntimeGives() {
        let e = ExtrasModel(calendar: london, now: { now })
        e.orders = OrderSpending.orders([mail(1, "Order A-11111 confirmed", "Order total: £10.00", daysAgo: 0.2)])
        #expect(e.spending.week.text == "£10.00")
        e.toggleSpending(.month)
        #expect(e.spendingOpen == .month)
        e.toggleSpending(.month)
        #expect(e.spendingOpen == nil)
    }
}

@MainActor @Suite struct SomedayTests {
    let london = MailFixtures.clock.calendar

    func model(_ records: [ReminderRecord]) -> (RemindersViewModel, InMemoryReminderStore) {
        let store = InMemoryReminderStore(records, clock: { now })
        let source = RemindersSource(store: store, snoozes: MemorySnoozes(), timeZone: london.timeZone, clock: { now })
        return (RemindersViewModel(source: source, now: { now }, calendar: london, openURL: { _ in }), store)
    }

    let records = [
        ReminderRecord(id: "R-1", title: "Plan a weekend in Porto", list: "Someday", created: now.addingTimeInterval(-90 * 86_400)),
        ReminderRecord(id: "R-2", title: "Learn to sharpen knives", list: "Someday", created: now.addingTimeInterval(-9 * 86_400)),
        ReminderRecord(id: "R-3", title: "Olive oil", list: "Shopping", created: now.addingTimeInterval(-86_400)),
        ReminderRecord(id: "R-4", title: "Pay the window cleaner", list: "Home", due: now.addingTimeInterval(86_400)),
        ReminderRecord(id: "R-5", title: "Call at the chemist", list: "Home", hasAlarm: true),
        ReminderRecord(id: "R-6", title: "Old shared item", list: "Shared", readOnly: true),
    ]

    @Test func undatedWithoutAlertsGroupedByList() async {
        let (m, _) = model(records)
        await m.refresh()
        #expect(Set(m.someday.map(\.id)) == ["R-1", "R-2", "R-3", "R-6"], "no date, no alert")
        let groups = ExtrasModel.somedayGroups(m.someday)
        #expect(groups.map(\.list) == ["Shared", "Shopping", "Someday"])
        #expect(groups.last?.items.map(\.id) == ["R-2", "R-1"], "newest first inside a list")
    }

    @Test func tickingOneOffCompletesIt() async {
        let (m, store) = model(records)
        await m.refresh()
        m.complete(m.someday.first { $0.id == "R-3" })
        await m.pending?.value
        #expect(!m.someday.contains { $0.id == "R-3" })
        #expect(await store.records.first { $0.id == "R-3" }?.completed == true)
    }

    @Test func givingADayMovesItToUpcoming() async throws {
        let (m, store) = model(records)
        await m.refresh()
        let porto = try #require(m.someday.first { $0.id == "R-1" })
        let saturday = london.date(from: DateComponents(year: 2026, month: 12, day: 5))!
        m.giveDay(porto, day: saturday)
        await m.pending?.value
        #expect(!m.someday.contains { $0.id == "R-1" })
        let due = try #require(await store.records.first { $0.id == "R-1" }?.due)
        #expect(london.isDate(due, inSameDayAs: saturday))
        #expect(m.status == "“Plan a weekend in Porto” is on Sat 5 Dec in Agenda")
        #expect(m.items.first { $0.id == "R-1" }?.due != nil, "Upcoming sees it dated")
    }

    @Test func aDatedReminderIsNeverChangedAndAFailedWriteSaysSo() async throws {
        let (m, store) = model(records)
        await m.refresh()
        await store.setDropWrites(true)
        let knives = try #require(m.someday.first { $0.id == "R-2" })
        m.giveDay(knives, day: now)
        await m.pending?.value
        #expect(m.status == RemindersError.notReadBack.errorDescription, "read back, or say it did not work")
        let source = RemindersSource(store: store, snoozes: MemorySnoozes(), timeZone: london.timeZone, clock: { now })
        try await source.giveDay("R-4", day: now.addingTimeInterval(9 * 86_400), calendar: london)
        #expect(await store.records.first { $0.id == "R-4" }?.due == records[3].due, "a reminder with a date is left alone")
    }

    @Test func listsFoldAndTheDayChoicesAreSensible() {
        var saved: ExtrasPreferences?
        let e = ExtrasModel(calendar: london, now: { now })
        e.savePreferences = { saved = $0 }
        e.toggleList("Shopping")
        #expect(e.isListFolded("Shopping") && saved?.foldedLists == ["Shopping"])
        #expect(e.dayChoices().map(\.label) == ["Today", "Tomorrow", "This weekend", "Next week"])
        let f = DateFormatter(); f.locale = Locale(identifier: "en_GB"); f.calendar = london; f.timeZone = london.timeZone; f.dateFormat = "EEE d"
        #expect(e.dayChoices().map { f.string(from: $0.day) } == ["Tue 1", "Wed 2", "Sat 5", "Mon 7"])
    }
}

private actor ListWriter: QuickAddWriting {
    var reminders: [NewReminder] = []
    func calendars() async throws -> [CalendarChoice] { [CalendarChoice(id: "cal-home", title: "Home")] }
    func reminderLists() async throws -> [ReminderListChoice] { [ReminderListChoice(id: "list-1", title: "Inbox"), ReminderListChoice(id: "list-2", title: "Errands")] }
    func addEvent(_ event: NewEvent) async throws -> String { "ev" }
    func addReminder(_ reminder: NewReminder) async throws -> String { reminders.append(reminder); return "rem-\(reminders.count)" }
    func remove(id: String) async throws {}
}

private struct OneAnswer: QuickAddInterpreting {
    func interpret(_ text: String, now: Date, calendar: Calendar) async -> QuickAddInterpretation {
        let json = #"{"kind":"reminder","title":"Buy stamps","date":"2026-12-05","time":"10:00","moment":"","minutes":0,"place":"","people":[],"allDay":false}"#
        return QuickAddPrompt.parse(json, request: text, today: TaskDay(now, calendar: calendar)).map { .intent($0) } ?? .failed("x")
    }
}

@MainActor @Suite struct QuickAddListChoiceTests {
    @Test func theCardStartsOnTheSettingsListAndAddsToTheOnePicked() async throws {
        let writer = ListWriter()
        let m = QuickAddModel(interpreter: OneAnswer(), writer: writer, settings: MemoryQuickAddSettings(QuickAddSettings(reminderListID: "list-2")),
                              now: { now })
        m.loadDestinations()
        m.text = "buy stamps"
        m.submit()
        await m.settle()
        if let q = m.question, let none = q.chips.first(where: { $0.answer == .skip }) { m.choose(none) }     // "No date"
        await m.settle()
        for _ in 0..<50 where m.lists.isEmpty { await Task.yield() }
        #expect(m.phase == .confirming && m.destination == .reminders("list-2"), "the default from Settings → Brief & Agenda")
        let choices = m.destinationChoices(for: .reminder)
        #expect(choices.map(\.title) == ["Default list", "Inbox", "Errands (your default)"])
        #expect(choices.map(\.chosen) == [false, false, true])

        m.destination = .reminders("list-1")          // picked on the card
        #expect(m.destinationChoices(for: .reminder).first { $0.chosen }?.title == "Inbox")
        m.add()
        await m.settle()
        #expect(await writer.reminders.map(\.listID) == ["list-1"])
        #expect(m.settings.reminderListID == "list-2", "a choice on the card does not change the default")
    }
}

@MainActor @Suite struct QuickNotesTests {
    @Test func notesAreKeptNewestFirstAndSurviveARelaunch() throws {
        let store = try CounterphaseStore.inMemory()
        var clock = now
        let e = ExtrasModel(notes: StoreQuickNotes(store: store), now: { clock })
        e.draft = "   "
        #expect(e.addNote() == nil, "blank lines are not kept")
        e.draft = "Ask Priya about the venue"
        e.addNote()
        clock = clock.addingTimeInterval(60)
        e.draft = "Read https://example.com/essay later\nsecond line"
        e.addNote()
        #expect(e.draft.isEmpty && e.notes.map(\.title) == ["Read https://example.com/essay later", "Ask Priya about the venue"])

        let again = ExtrasModel(notes: StoreQuickNotes(store: store), now: { clock })
        #expect(again.notes.map(\.text) == e.notes.map(\.text), "kept in the store")
    }

    @Test func deleteUndoCopyAndSend() {
        let e = ExtrasModel(now: { now })
        var copied: [String] = [], sent: [(String, QuickNoteDestination)] = []
        e.copy = { copied.append($0) }
        e.send = { sent.append(($0.text, $1)) }
        e.draft = "Pick up the dry cleaning"
        let n = e.addNote()!
        e.copyNote(n.id)
        #expect(copied == ["Pick up the dry cleaning"] && e.noteStatus == "Copied")
        e.sendNote(n.id, to: .agent)
        #expect(sent.map(\.1) == [.agent])
        e.deleteNote(n.id)
        #expect(e.notes.isEmpty && e.noteStatus == "Note deleted")
        e.undoDelete()
        #expect(e.notes.map(\.id) == [n.id] && e.deleted == nil)
    }

    @Test func sendToGoesThroughTheAppsOwnVerbs() {
        let s = ShellModel.fixtures()
        s.extras.draft = "Worth reading: https://example.com/long-read"
        let withLink = s.extras.addNote()!
        s.extras.draft = "Just a thought"
        let plain = s.extras.addNote()!
        #expect(s.extras.canSend(.readingList, withLink) && !s.extras.canSend(.readingList, plain), "the Reading list needs a link")
        #expect(s.extras.canSend(.knowledge, plain))
        #expect(!s.extras.canSend(.agent, plain), "no agents in the fixture shell")
        #expect(withLink.link?.absoluteString == "https://example.com/long-read")
    }

    @Test func quickNoteKeyOpensThePanelOnTheNote() {
        let s = ShellModel.fixtures()
        s.sideOpen = false
        s.extras.setShown(.notes, false)
        let before = s.extras.noteFocusRequest
        s.openQuickNote()
        #expect(s.showsSidePanel && s.extras.shows(.notes) && s.extras.noteFocusRequest == before + 1)
    }
}

@MainActor @Suite struct ExtrasPreferencesTests {
    @Test func sectionsSwitchAndFoldAndAreSaved() throws {
        var saved: [ExtrasPreferences] = []
        let e = ExtrasModel(now: { now })
        e.savePreferences = { saved.append($0) }
        #expect(ExtrasSection.allCases.allSatisfy(e.shows), "every section on by default")
        e.setShown(.spending, false)
        e.toggleFold(.someday)
        #expect(!e.shows(.spending) && e.isFolded(.someday))
        #expect(saved.last == ExtrasPreferences(hidden: [.spending], folded: [.someday]))
        e.setShown(.spending, false)
        #expect(saved.count == 2, "no change, no save")
    }

    @Test func anUnknownSectionFromANewerBuildIsDropped() throws {
        let json = #"{"hidden":["spending","commute"],"folded":["notes"],"foldedLists":["Shopping"]}"#
        let p = try JSONDecoder().decode(ExtrasPreferences.self, from: Data(json.utf8))
        #expect(p.hidden == [.spending] && p.folded == [.notes] && p.foldedLists == ["Shopping"])
    }

    @Test func sectionOrderIsTheOwners() {
        #expect(ExtrasSection.allCases.map(\.title) == ["Needs a hand", "Clocks", "Calendar", "Weather", "Markets", "Countdowns", "Trips",
                                                         "Tracking", "Spending", "Stats", "Someday", "Quick note", "Focus timer", "Sound", "Bonsai"])
        #expect(ExtrasSection.calm == [.focusTimer, .sound, .bonsai], "the three from the Brief, grouped in the ⋯ menu")
        #expect(ExtrasSection.calm.map(\.symbol) == ["timer", "speaker.wave.2.fill", "leaf.fill"])
    }

    @Test func theNewSectionsFoldHideMoveAndReveal() {
        var saved: [ExtrasPreferences] = []
        let e = ExtrasModel(now: { now })
        e.savePreferences = { saved.append($0) }
        var hidden: [ExtrasSection] = []
        e.sectionHidden = { hidden.append($0) }
        e.load(ExtrasPreferences().meeting(ExtrasLegacy()))
        hidden = []      // the empty glance sections, out of the panel from the start
        #expect(ExtrasSection.calm.allSatisfy { e.shows($0) && e.isFolded($0) }, "a new user finds them folded, not hidden")
        e.toggleFold(.focusTimer)
        #expect(!e.isFolded(.focusTimer))
        e.move(.bonsai, .top)
        #expect(e.ordered.first == .bonsai)
        e.move(.sound, before: .tracking)
        #expect(Array(e.ordered.prefix(2)) == [.bonsai, .needsAHand] && e.ordered.firstIndex(of: .sound)! + 1 == e.ordered.firstIndex(of: .tracking)!)
        e.setShown(.bonsai, false)
        #expect(!e.shows(.bonsai) && hidden == [.bonsai])
        e.setShown(.bonsai, false)
        #expect(hidden == [.bonsai], "hidden once")
        e.reveal(.bonsai)
        e.reveal(.sound)
        #expect(e.shows(.bonsai) && !e.isFolded(.bonsai) && !e.isFolded(.sound), "from the ⋯ menu: shown open")
        #expect(saved.last?.ordered.first == .bonsai, "the order is saved")
        // Kept and read back as it was.
        let back = try! JSONDecoder().decode(ExtrasPreferences.self, from: JSONEncoder().encode(e.preferences))
        #expect(back == e.preferences)
    }
}

/// The panel's first look at Focus timer, Sound and Bonsai (3 December 2026), from what the Brief had.
@Suite struct ExtrasMigrationTests {
    @Test func aNewUserGetsThemFoldedNotHidden() {
        let p = ExtrasPreferences().meeting(ExtrasLegacy(focus: FocusToolPreferences(), bonsai: BonsaiPreferences()))
        #expect(Set(p.hidden) == Set(ExtrasSection.glances + [.calendar]), "only the empty glance sections and optional calendar wait in Add a section…")
        #expect(p.folded == ExtrasSection.calm)
        #expect(Set(p.met) == Set(ExtrasSection.allCases))
        #expect(p.meeting(ExtrasLegacy(timer: true, sound: true, bonsaiGrowing: true)) == p, "once: a later look changes nothing")
    }

    @Test func whatYouHadOnTheBriefShowsOpen() throws {
        let focus = try JSONDecoder().decode(FocusToolPreferences.self, from: Data(#"{"shown":["pomodoro","sound"],"focusMinutes":50}"#.utf8))
        let bonsai = try JSONDecoder().decode(BonsaiPreferences.self,
                                              from: Data(#"{"enabled":true,"style":"maple","size":2.4,"spot":{"side":"left","level":"bottom"},"offerAnswered":true}"#.utf8))
        // Someone who had folded Someday and moved notes up keeps that.
        let before = ExtrasPreferences(folded: [.someday], order: [.notes])
        let p = before.meeting(ExtrasLegacy(focus: focus, bonsai: bonsai))
        #expect(ExtrasSection.calm.allSatisfy { p.shows($0) && !p.isFolded($0) })
        #expect(p.folded == [.someday] && p.ordered.first == .notes)
        #expect(bonsai.enabled && bonsai.style == .maple, "the Brief's size and place are passed over, the tree kept")
    }

    @Test func onlyWhatYouUsedOpens() {
        let p = ExtrasPreferences().meeting(ExtrasLegacy(timer: false, sound: true))
        #expect(p.isFolded(.focusTimer) && !p.isFolded(.sound) && p.isFolded(.bonsai))
        #expect(Set(p.hidden) == Set(ExtrasSection.glances + [.calendar]))
    }

    @Test func aBonsaiYouTurnedDownOrHidStaysHidden() {
        let declined = BonsaiPreferences(enabled: false, offerAnswered: true)
        let p = ExtrasPreferences().meeting(ExtrasLegacy(focus: FocusToolPreferences(), bonsai: declined))
        #expect(!p.shows(.bonsai) && p.shows(.focusTimer) && p.shows(.sound))
        let unanswered = ExtrasPreferences().meeting(ExtrasLegacy(focus: FocusToolPreferences(), bonsai: BonsaiPreferences()))
        #expect(unanswered.shows(.bonsai) && unanswered.isFolded(.bonsai), "never asked: folded, with its picker inside")
    }

    @Test func aRecordFromBeforeTheMoveIsMetOnceAndKeepsItsChoices() throws {
        let old = try JSONDecoder().decode(ExtrasPreferences.self, from: Data(#"{"hidden":["spending"],"folded":["notes"],"order":["someday"]}"#.utf8))
        #expect(old.met.isEmpty)
        let p = old.meeting(ExtrasLegacy(timer: true))
        #expect(p.hidden.filter { $0.glance == nil && $0 != .calendar } == [.spending] && p.isFolded(.notes) && p.ordered.first == .someday)
        #expect(!p.isFolded(.focusTimer) && p.isFolded(.sound) && p.isFolded(.bonsai))
        // Hidden after the first look: never brought back by a later one.
        var later = p
        later.hidden.append(.focusTimer)
        #expect(later.meeting(ExtrasLegacy(timer: true)) == later)
    }
}

/// The reader's section order (3 December 2026): moves, drops and an older record without an order.
@Suite struct ExtrasOrderTests {
    @Test func movesAndDropsKeepEverySectionOnce() {
        var p = ExtrasPreferences()
        #expect(p.ordered == ExtrasSection.allCases)
        p.order = ExtrasModel.moved(p.ordered, .notes, .top)
        #expect(p.ordered.first == .notes && p.ordered.count == ExtrasSection.allCases.count)
        p.order = ExtrasModel.moved(p.ordered, .notes, .down)
        #expect(Array(p.ordered.prefix(2)) == [.needsAHand, .notes])
        p.order = ExtrasModel.moved(p.ordered, .needsAHand, .bottom)
        #expect(p.ordered.last == .needsAHand)
        #expect(ExtrasModel.moved(p.ordered, .needsAHand, .down) == p.ordered, "already last")
        p.order = [.spending]
        #expect(p.ordered == [.spending, .needsAHand, .clocks, .calendar, .weather, .markets, .countdowns, .trips, .tracking, .stats, .someday, .notes,
                              .focusTimer, .sound, .bonsai],
                "missing sections follow in the default order")
    }

    @Test func theOrderIsKeptAndOldRecordsStillRead() throws {
        let p = ExtrasPreferences(order: [.notes, .someday])
        let back = try JSONDecoder().decode(ExtrasPreferences.self, from: JSONEncoder().encode(p))
        #expect(back.ordered.prefix(2) == [.notes, .someday])
        let old = try JSONDecoder().decode(ExtrasPreferences.self, from: Data(#"{"hidden":["spending"],"folded":[]}"#.utf8))
        #expect(old.ordered == ExtrasSection.allCases && old.hidden == [.spending])
        let future = try JSONDecoder().decode(ExtrasPreferences.self, from: Data(#"{"order":["commute","notes"]}"#.utf8))
        #expect(future.ordered.first == .notes)
    }
}
