// Task apps on fakes: nothing is created without the preview's confirm, the proposal fills the preview (or the title
// does), the Brief's due list is cached and survives a closed Things, Complete restores on failure, the Todoist
// connector's requests and error classes, the Things connector never launching Things, the token's Keychain account,
// and the Brief section rendering. Synthetic tasks only; no network, no AppleScript.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import SwiftUI
import Testing
@testable import CounterphaseUI

// MARK: - Fakes

final class FakeTaskConnector: TaskAppConnector, @unchecked Sendable {
    let kind: TaskAppKind
    private let lock = NSLock()
    private var _created: [TaskDraft] = []
    private var _completed: [String] = []
    private var _dueCalls = 0
    var dueResult: Result<[DueTask], TaskAppError>
    var createError: TaskAppError?
    var completeError: TaskAppError?
    var projectList: [TaskProject] = [TaskProject(id: "inbox", name: "Inbox", inbox: true), TaskProject(id: "p-home", name: "Home")]

    init(_ kind: TaskAppKind, due: [DueTask] = []) { self.kind = kind; dueResult = .success(due) }

    var created: [TaskDraft] { lock.withLock { _created } }
    var completed: [String] { lock.withLock { _completed } }
    var dueCalls: Int { lock.withLock { _dueCalls } }

    func test() async throws -> String { "Connected" }
    func projects() async throws -> [TaskProject] { projectList }
    func due(calendar: Calendar) async throws -> [DueTask] {
        lock.withLock { _dueCalls += 1 }
        return try dueResult.get()
    }
    func create(_ task: ConfirmedTask) async throws -> TaskCreated {
        if let createError { throw createError }
        lock.withLock { _created.append(task.draft) }
        return TaskCreated(message: "Added to \(kind.title)", remoteID: "new-1", openURL: URL(string: "todoist://task?id=new-1"))
    }
    func complete(_ task: DueTask) async throws {
        if let completeError { throw completeError }
        lock.withLock { _completed.append(task.remoteID) }
    }
    func openURL(for task: DueTask?) -> URL? { URL(string: "todoist://today") }
}

/// Answers once released, so a test can act while the model is "running".
actor ProposalGate {
    private var open = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    func wait() async { if open { return }; await withCheckedContinuation { waiters.append($0) } }
    func release() { open = true; waiters.forEach { $0.resume() }; waiters = [] }
}

final class FakeProposer: TaskProposing, @unchecked Sendable {
    let result: TaskProposalResult
    let gate: ProposalGate?
    private let lock = NSLock()
    private var _items: [TaskSourceItem] = []
    var items: [TaskSourceItem] { lock.withLock { _items } }
    init(_ result: TaskProposalResult, gate: ProposalGate? = nil) { self.result = result; self.gate = gate }
    func modelName() async -> String? { "qwen-test" }
    func propose(_ item: TaskSourceItem, today: TaskDay) async -> TaskProposalResult {
        lock.withLock { _items.append(item) }
        await gate?.wait()
        return result
    }
}

private let taskNow = Date(timeIntervalSince1970: 1_796_212_800)      // Wed 2 December 2026, 12:00 UTC
private let taskCalendar: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "Europe/London")!
    return c
}()
private let taskToday = TaskDay(year: 2026, month: 12, day: 2)!

@MainActor
private func until(_ condition: @MainActor () -> Bool, _ label: String = "condition") async {
    for _ in 0..<400 {
        if condition() { return }
        try? await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("timed out waiting for \(label)")
}

@MainActor
struct TaskHarness {
    let store: CounterphaseStore
    let secrets: MemorySecrets
    let todoist: FakeTaskConnector
    let things: FakeTaskConnector
    let model: TaskAppsModel
    var clock: Clock

    final class Clock: @unchecked Sendable { var now = taskNow }

    init(proposer: any TaskProposing = NoTaskProposer(), todoistOn: Bool = true, thingsOn: Bool = false, thingsReads: Bool = false,
         todoistDue: [DueTask] = [], thingsDue: [DueTask] = []) throws {
        store = try CounterphaseStore.inMemory()
        secrets = MemorySecrets()
        var s = TaskAppSettings()
        s.todoist = todoistOn
        s.things = thingsOn
        s.thingsReadsToday = thingsReads
        try store.setSetting(TaskAppSettings.key, json: s)
        let todoist = FakeTaskConnector(.todoist, due: todoistDue), things = FakeTaskConnector(.things, due: thingsDue)
        self.todoist = todoist; self.things = things
        let clock = Clock()
        self.clock = clock
        model = TaskAppsModel(store: store, secrets: secrets, proposer: proposer, thingsInstalled: { true }, calendar: taskCalendar,
                              now: { clock.now }, factory: { $0 == .todoist ? todoist : things })
        model.body = { _ in "Please pay the invoice by Friday 4 December. Thanks, Sam" }
    }

    static func mail(_ title: String = "Invoice 42 from Sam", blocked: String? = nil) -> KnowledgeSubject {
        var s = KnowledgeSubject(key: "abc123@example.test", kind: .mail, title: title, author: "Sam Example", address: "sam@example.test",
                                 date: taskNow, mailID: 7)
        s.aiBlocked = blocked
        return s
    }
}

// MARK: - The confirm guard and the preview

@MainActor @Suite struct TaskAddTests {
    @Test func nothingIsCreatedWithoutConfirm() async throws {
        let gate = ProposalGate()
        let proposal = TaskProposal(title: "Pay Sam's invoice", due: TaskDay(iso: "2026-12-04"), note: "£120")
        let h = try TaskHarness(proposer: FakeProposer(.proposal(proposal), gate: gate))
        h.model.beginAdd(TaskHarness.mail())
        let add = try #require(h.model.adding)
        await until({ add.phase == .proposing }, "proposing")
        // ⌘↩ while the model is still writing does nothing.
        #expect(!add.canConfirm)
        add.confirm()
        #expect(add.pending == nil)
        await gate.release()
        await until({ add.phase == .ready }, "ready")
        #expect(h.todoist.created.isEmpty)            // a proposal alone creates nothing
        add.title = "Pay Sam's invoice today"          // the reader's edit is what goes
        add.confirm()
        await add.pending?.value
        #expect(h.todoist.created.count == 1)
        let d = try #require(h.todoist.created.first)
        #expect(d.title == "Pay Sam's invoice today")
        #expect(d.due == TaskDay(iso: "2026-12-04"))
        #expect(d.note == "£120")
        #expect(d.link?.absoluteString == "message://%3Cabc123%40example.test%3E")
        #expect(add.phase == .added("Added to Todoist"))
        // A second ⌘↩ after adding never adds again.
        add.confirm()
        #expect(h.todoist.created.count == 1)
    }

    /// After acting, the lists update at once: a task added for today is read into the Brief straight away.
    @Test func aTaskAddedForTodayShowsInTheBriefAtOnce() async throws {
        let h = try TaskHarness()
        h.model.beginAdd(TaskHarness.mail())
        let add = try #require(h.model.adding)
        await until({ add.phase == .ready }, "ready")
        add.hasDue = true
        add.dueDate = taskNow
        add.confirm()
        await add.pending?.value
        await until({ h.todoist.dueCalls == 1 }, "due read again")
        await h.model.pending?.value
        #expect(h.todoist.created.count == 1)
    }

    @Test func emptyTitleCannotBeConfirmed() async throws {
        let h = try TaskHarness()
        h.model.beginAdd(TaskHarness.mail())
        let add = try #require(h.model.adding)
        await until({ add.phase == .ready }, "ready")
        add.title = "  \n "
        #expect(!add.canConfirm)
        add.confirm()
        #expect(h.todoist.created.isEmpty)
    }

    @Test func cancelCreatesNothing() async throws {
        let h = try TaskHarness(proposer: FakeProposer(.proposal(TaskProposal(title: "Pay"))))
        h.model.beginAdd(TaskHarness.mail())
        let add = try #require(h.model.adding)
        await until({ add.phase == .ready }, "ready")
        add.cancel()
        #expect(h.model.adding == nil)
        #expect(h.todoist.created.isEmpty)
    }

    @Test func noModelUsesTheSubject() async throws {
        let h = try TaskHarness()
        h.model.beginAdd(TaskHarness.mail("Re: Boiler service."))
        let add = try #require(h.model.adding)
        await until({ add.phase == .ready }, "ready")
        #expect(add.title == "Boiler service")
        #expect(!add.hasDue)
        #expect(add.modelNote.contains("No model"))
    }

    @Test func failedModelFallsBackToTheTitleNotAnotherModel() async throws {
        let proposer = FakeProposer(.failed("The model could not be reached"))
        let h = try TaskHarness(proposer: proposer)
        h.model.beginAdd(TaskHarness.mail("Boiler service"))
        let add = try #require(h.model.adding)
        await until({ add.phase == .ready }, "ready")
        #expect(add.title == "Boiler service")
        #expect(add.modelNote == "The model could not be reached; using the title.")
        #expect(proposer.items.count == 1)
    }

    @Test func proposalFillsThePreview() async throws {
        let proposer = FakeProposer(.proposal(TaskProposal(title: "Pay Sam's invoice", due: TaskDay(iso: "2026-12-04"), note: "£120")))
        let h = try TaskHarness(proposer: proposer)
        h.model.beginAdd(TaskHarness.mail())
        let add = try #require(h.model.adding)
        await until({ add.phase == .ready }, "ready")
        #expect(add.title == "Pay Sam's invoice")
        #expect(add.hasDue)
        #expect(add.draft.due == TaskDay(iso: "2026-12-04"))
        #expect(add.modelNote.contains("qwen-test"))
        #expect(proposer.items.first?.text.contains("Friday 4 December") == true)
        #expect(add.confirmLabel == "Add to Todoist")
        await until({ !add.projects.isEmpty }, "projects")
        #expect(add.projects.map(\.name) == ["Home"])       // the Inbox is the default, not listed twice
    }

    @Test func blockedSourceNeverReachesTheModel() async throws {
        let proposer = FakeProposer(.proposal(TaskProposal(title: "Should not be used")))
        let h = try TaskHarness(proposer: proposer)
        h.model.beginAdd(TaskHarness.mail("Group chat", blocked: "Telegram's terms keep this from AI"))
        let add = try #require(h.model.adding)
        await until({ add.phase == .ready }, "ready")
        #expect(proposer.items.isEmpty)
        #expect(add.title == "Group chat")
    }

    @Test func noAppConnectedOpensNothing() async throws {
        let h = try TaskHarness(todoistOn: false)
        var notices: [String] = []
        h.model.notice = { notices.append($0) }
        h.model.beginAdd(TaskHarness.mail())
        #expect(h.model.adding == nil)
        #expect(h.model.addLabel == nil)
        #expect(notices.first?.contains("Settings → Accounts") == true)
    }

    @Test func failedCreateSaysSoAndChoiceIsRemembered() async throws {
        let h = try TaskHarness(thingsOn: true)
        h.todoist.createError = .maybeSent
        h.model.beginAdd(TaskHarness.mail())
        let add = try #require(h.model.adding)
        #expect(add.apps == [.todoist, .things])
        await until({ add.phase == .ready }, "ready")
        add.projectID = "p-home"
        add.confirm()
        await add.pending?.value
        #expect(add.phase == .failed(TaskAppError.maybeSent.message(.todoist)))
        #expect(h.model.settings.todoistProject == "p-home")
        // Switching to Things sends the Things draft (no project id), still only on confirm.
        add.app = .things
        add.listName = "Home"
        add.confirm()
        await add.pending?.value
        #expect(h.things.created.first?.listName == "Home")
        #expect(h.things.created.first?.projectID == nil)
        #expect(h.model.settings.sendTo == .things)
    }
}

// MARK: - The Brief

@MainActor @Suite struct TaskBriefTests {
    let overdue = DueTask(app: .todoist, remoteID: "t1", title: "Renew the parking permit", due: taskToday.adding(days: -2), project: "Home")
    let todayTask = DueTask(app: .todoist, remoteID: "t2", title: "Water the plants", due: taskToday, time: "14:00")
    let thingsTask = DueTask(app: .things, remoteID: "A1b2", title: "Stretch", due: nil)

    @Test func readsOrdersAndCaches() async throws {
        let h = try TaskHarness(todoistDue: [todayTask, overdue])
        h.model.refreshDue()
        await h.model.pending?.value
        #expect(h.model.due.map(\.remoteID) == ["t1", "t2"])
        #expect(h.model.showsInBrief)
        #expect(h.todoist.dueCalls == 1)
        h.model.refreshDue()                 // within ten minutes: no network
        #expect(h.todoist.dueCalls == 1)
        h.clock.now = taskNow.addingTimeInterval(601)
        h.model.refreshDue()
        await h.model.pending?.value
        #expect(h.todoist.dueCalls == 2)
        h.model.refreshDue(force: true)      // Sync Now
        await h.model.pending?.value
        #expect(h.todoist.dueCalls == 3)
        // A cold start shows the last read before any network.
        let again = TaskAppsModel(store: h.store, secrets: h.secrets, calendar: taskCalendar, now: { taskNow }, factory: { _ in h.todoist })
        #expect(again.due.map(\.remoteID) == ["t1", "t2"])
    }

    @Test func closedThingsKeepsItsLastList() async throws {
        let h = try TaskHarness(thingsOn: true, thingsReads: true, todoistDue: [todayTask], thingsDue: [thingsTask])
        h.model.refreshDue()
        await h.model.pending?.value
        #expect(Set(h.model.due.map(\.remoteID)) == ["t2", "A1b2"])
        h.things.dueResult = .failure(.notRunning)
        h.model.refreshDue(force: true)
        await h.model.pending?.value
        #expect(Set(h.model.due.map(\.remoteID)) == ["t2", "A1b2"])
        #expect(h.model.dueNote == "Open Things to see today's to-dos here.")
    }

    @Test func thingsIsReadOnlyWhenAllowed() async throws {
        let h = try TaskHarness(todoistOn: false, thingsOn: true, thingsReads: false, thingsDue: [thingsTask])
        h.model.refreshDue(force: true)
        #expect(h.things.dueCalls == 0)
        #expect(!h.model.showsInBrief)
    }

    @Test func completeLeavesAndComesBackOnFailure() async throws {
        let h = try TaskHarness(todoistDue: [overdue, todayTask])
        h.model.refreshDue()
        await h.model.pending?.value
        h.model.complete(todayTask)
        #expect(h.model.due.map(\.remoteID) == ["t1"])
        await h.model.pending?.value
        #expect(h.todoist.completed == ["t2"])
        #expect(h.model.status == "Done in Todoist")
        h.todoist.completeError = .offline
        h.model.complete(overdue)
        #expect(h.model.due.isEmpty)
        await h.model.pending?.value
        #expect(h.model.due.map(\.remoteID) == ["t1"])
        #expect(h.model.status == TaskAppError.offline.message(.todoist))
    }

    @Test func briefRefreshReadsTasks() async throws {
        let h = try TaskHarness(todoistDue: [overdue])
        let brief = BriefFixtures.model(mailActions: PreviewMailActions())
        brief.tasks = h.model
        brief.refresh()
        await h.model.pending?.value
        #expect(h.todoist.dueCalls == 1)
        #expect(h.model.due.first?.title == "Renew the parking permit")
    }

    @Test func briefSectionRenders() async throws {
        let h = try TaskHarness(todoistDue: [overdue, todayTask])
        h.model.refreshDue()
        await h.model.pending?.value
        for scheme in [ColorScheme.light, .dark] {
            let view = BriefTasksSection(model: h.model, calendar: taskCalendar).frame(width: 700)
                .counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            let renderer = ImageRenderer(content: view)
            let image = try #require(renderer.cgImage)
            #expect(image.width >= 700)
        }
        let add = TaskHarness.mail()
        h.model.beginAdd(add)
        let preview = try #require(h.model.adding)
        await until({ preview.phase == .ready }, "ready")
        let sheet = TaskAddSheet(model: preview).counterphaseTheme().environment(\.apStaticRendering, true)
        #expect(ImageRenderer(content: sheet).cgImage != nil)
    }
}

// MARK: - Settings

@MainActor @Suite struct TaskSettingsTests {
    @Test func tokenIsSavedUnderTheExactOriginAndDeletedOnDisconnect() async throws {
        let h = try TaskHarness(todoistOn: false)
        h.model.tokenField = "not a token"
        h.model.saveTodoistToken()
        #expect(h.model.problems[.todoist] == "That does not look like a Todoist token.")
        #expect(h.secrets.all.isEmpty)
        h.model.tokenField = " 0123456789abcdef0123456789abcdef01234567 "
        h.model.saveTodoistToken()
        #expect(h.secrets.all == ["taskapp.todoist@https://api.todoist.com": "0123456789abcdef0123456789abcdef01234567"])
        #expect(h.model.tokenField.isEmpty)
        #expect(h.model.settings.todoist)
        await h.model.pending?.value
        #expect(h.model.settings.tested["todoist"] == "Connected")
        h.model.disconnect(.todoist)
        #expect(h.secrets.all.isEmpty)
        #expect(!h.model.settings.todoist)
        #expect(h.model.addLabel == nil)
    }

    @Test func settingsDecodeOldAndPartialRows() throws {
        let s = try JSONDecoder().decode(TaskAppSettings.self, from: Data(#"{"todoist":true,"sendTo":"wunderlist"}"#.utf8))
        #expect(s.todoist && s.showInBrief && s.sendTo == nil)
        #expect(s.preferred == .todoist)
        var both = TaskAppSettings()
        both.todoist = true; both.things = true; both.sendTo = .things
        #expect(both.preferred == .things)
        #expect(both.readable == [.todoist])          // Things only once reading Today is allowed
    }
}

// MARK: - Connectors

/// Answers each request from a closure; records them.
final class FakeTaskHTTP: TaskHTTP, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [URLRequest] = []
    let answer: @Sendable (URLRequest) throws -> (Int, String)
    init(_ answer: @escaping @Sendable (URLRequest) throws -> (Int, String)) { self.answer = answer }
    var requests: [URLRequest] { lock.withLock { _requests } }
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { _requests.append(request) }
        let (status, body) = try answer(request)
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!)
    }
}

final class FakeThingsBridge: ThingsBridge, @unchecked Sendable {
    var installed = true
    var running = true
    var scriptAnswer: Result<String, TaskAppError> = .success("")
    private let lock = NSLock()
    private var _opened: [URL] = []
    private var _scripts: [String] = []
    var opened: [URL] { lock.withLock { _opened } }
    var scripts: [String] { lock.withLock { _scripts } }
    func isInstalled() -> Bool { installed }
    func isRunning() -> Bool { running }
    func open(_ url: URL) async -> Bool { lock.withLock { _opened.append(url) }; return true }
    func run(_ source: String) async throws -> String { lock.withLock { _scripts.append(source) }; return try scriptAnswer.get() }
}

@MainActor @Suite struct TaskConnectorTests {
    /// Connectors take only confirmed drafts; tests get one through the preview, as the app does.
    func confirmed(_ app: TaskAppKind, connector: any TaskAppConnector, title: String = "Pay Sam's invoice") async throws -> ConfirmedTask? {
        final class Box: TaskAppConnector, @unchecked Sendable {
            let kind: TaskAppKind
            var got: ConfirmedTask?
            init(_ k: TaskAppKind) { kind = k }
            func test() async throws -> String { "" }
            func projects() async throws -> [TaskProject] { [] }
            func due(calendar: Calendar) async throws -> [DueTask] { [] }
            func create(_ task: ConfirmedTask) async throws -> TaskCreated { got = task; return TaskCreated(message: "", remoteID: nil, openURL: nil) }
            func complete(_ task: DueTask) async throws {}
            func openURL(for task: DueTask?) -> URL? { nil }
        }
        let box = Box(app)
        let store = try CounterphaseStore.inMemory()
        var s = TaskAppSettings()
        s.todoist = true; s.things = true; s.sendTo = app
        try store.setSetting(TaskAppSettings.key, json: s)
        let m = TaskAppsModel(store: store, secrets: MemorySecrets(), calendar: taskCalendar, now: { taskNow }, factory: { _ in box })
        m.beginAdd(TaskHarness.mail(title))
        let add = try #require(m.adding)
        await until({ add.phase == .ready }, "ready")
        add.hasDue = true
        add.dueDate = taskCalendar.date(from: DateComponents(year: 2026, month: 12, day: 4, hour: 12))!
        add.note = "£120"
        add.confirm()
        await add.pending?.value
        return box.got
    }

    @Test func todoistCreateSendsOnceWithTheBearerToken() async throws {
        let http = FakeTaskHTTP { _ in (200, #"{"id":"6X7rM8997g3RQmvh","content":"Pay Sam's invoice"}"#) }
        let c = TodoistConnector(http: http, token: { "synthetic-token" }, hasApp: { true })
        let task = try #require(try await confirmed(.todoist, connector: c))
        let created = try await c.create(task)
        #expect(created.remoteID == "6X7rM8997g3RQmvh")
        #expect(created.openURL?.absoluteString == "todoist://task?id=6X7rM8997g3RQmvh")
        #expect(http.requests.count == 1)
        let r = try #require(http.requests.first)
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic-token")
        #expect(String(decoding: r.httpBody ?? Data(), as: UTF8.self).contains(#""due_date":"2026-12-04""#))
    }

    @Test func todoistErrorsAreClassified() async throws {
        let unauthorised = TodoistConnector(http: FakeTaskHTTP { _ in (401, "{}") }, token: { "t" })
        await #expect(throws: TaskAppError.unauthorized) { try await unauthorised.due(calendar: taskCalendar) }
        let noToken = TodoistConnector(http: FakeTaskHTTP { _ in (200, "{}") }, token: { nil })
        await #expect(throws: TaskAppError.missingToken) { try await noToken.due(calendar: taskCalendar) }
        let limited = TodoistConnector(http: FakeTaskHTTP { _ in (429, "{}") }, token: { "t" })
        await #expect(throws: TaskAppError.rateLimited) { try await limited.projects() }
        // A dropped connection on a create may have delivered it: never "nothing was sent".
        let dropped = TodoistConnector(http: FakeTaskHTTP { _ in throw URLError(.networkConnectionLost) }, token: { "t" })
        let task = try #require(try await confirmed(.todoist, connector: dropped))
        await #expect(throws: TaskAppError.maybeSent) { try await dropped.create(task) }
        await #expect(throws: TaskAppError.offline) { try await dropped.due(calendar: taskCalendar) }
        let offline = TodoistConnector(http: FakeTaskHTTP { _ in throw URLError(.notConnectedToInternet) }, token: { "t" })
        await #expect(throws: TaskAppError.offline) { try await offline.create(task) }
    }

    @Test func todoistDueFollowsCursorsAndNamesProjects() async throws {
        let http = FakeTaskHTTP { r in
            let url = r.url!.absoluteString
            if url.contains("/projects") { return (200, #"{"results":[{"id":"p1","name":"Inbox","inbox_project":true},{"id":"p2","name":"Home"}],"next_cursor":null}"#) }
            if url.contains("cursor=c2") { return (200, #"{"results":[{"id":"b","content":"Second page","project_id":"p1","due":{"date":"2026-12-02"}}],"next_cursor":null}"#) }
            return (200, #"{"results":[{"id":"a","content":"First page","project_id":"p2","due":{"date":"2026-11-30"}},{"id":"x","content":"Done","checked":true}],"next_cursor":"c2"}"#)
        }
        let c = TodoistConnector(http: http, token: { "t" })
        let tasks = try await c.due(calendar: taskCalendar)
        #expect(tasks.map(\.remoteID) == ["a", "b"])
        #expect(tasks.map(\.project) == ["Home", "Inbox"])
        #expect(http.requests.first?.url?.absoluteString.contains("query=today%20%7C%20overdue") == true)
        // Closing goes to /tasks/{id}/close.
        try await c.complete(tasks[0])
        #expect(http.requests.last?.url?.absoluteString == "https://api.todoist.com/api/v1/tasks/a/close")
        #expect(http.requests.last?.httpMethod == "POST")
    }

    @Test func thingsNeverLaunchesThings() async throws {
        let bridge = FakeThingsBridge()
        bridge.running = false
        let c = ThingsConnector(bridge: bridge)
        await #expect(throws: TaskAppError.notRunning) { try await c.due(calendar: taskCalendar) }
        await #expect(throws: TaskAppError.notRunning) { try await c.complete(DueTask(app: .things, remoteID: "A1b2", title: "x", due: nil)) }
        #expect(bridge.scripts.isEmpty)
        bridge.running = true
        bridge.scriptAnswer = .success("A1b2\u{1F}Stretch\u{1F}\u{1F}\u{1E}")
        #expect(try await c.due(calendar: taskCalendar).map(\.title) == ["Stretch"])
        bridge.scriptAnswer = .failure(.notAllowed)
        await #expect(throws: TaskAppError.notAllowed) { try await c.due(calendar: taskCalendar) }
    }

    @Test func thingsAddOpensTheURLInTheBackground() async throws {
        let bridge = FakeThingsBridge()
        bridge.running = false              // adding through the URL scheme needs no permission and no running app
        let c = ThingsConnector(bridge: bridge)
        let task = try #require(try await confirmed(.things, connector: c, title: "Book the boiler service"))
        let created = try await c.create(task)
        #expect(created.message == "Sent to Things")
        #expect(bridge.opened.first?.absoluteString.hasPrefix("things:///add?title=Book%20the%20boiler%20service&notes=%C2%A3120") == true)
        #expect(bridge.opened.first?.absoluteString.contains("&deadline=2026-12-04&") == true)
        #expect(bridge.scripts.isEmpty)
        bridge.installed = false
        await #expect(throws: TaskAppError.notInstalled) { try await c.create(task) }
    }
}
