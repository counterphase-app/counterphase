import Darwin
import Foundation
import XCTest
@testable import RemindersHelperCore

/// Pure in-memory fake store. Never touches EventKit or the machine's real Reminders database.
final class FakeRemindersStore: RemindersStore, @unchecked Sendable {
    private let lock = NSLock()
    var state: AuthState
    var nextStateOnRequest: AuthState
    var requestCalls = 0
    var lists: [ReminderList]
    var tasks: [ReminderTask]
    var completedIds: [String] = []
    var createdTitles: [String] = []
    private var nextId = 100

    init(
        state: AuthState = .notDetermined,
        nextStateOnRequest: AuthState = .authorized,
        lists: [ReminderList] = [
            ReminderList(id: "list-default", name: "Reminders", isDefault: true),
            ReminderList(id: "list-home", name: "Home", isDefault: false),
        ],
        tasks: [ReminderTask] = []
    ) {
        self.state = state
        self.nextStateOnRequest = nextStateOnRequest
        self.lists = lists
        self.tasks = tasks
    }

    func authorizationStatus() -> AuthState {
        lock.withLock { state }
    }

    func requestFullAccess() async -> AuthState {
        lock.withLock {
            requestCalls += 1
            if state == .notDetermined {
                state = nextStateOnRequest
            }
            return state
        }
    }

    func listTasks(now: Date, daysAhead: Int, timeZone: TimeZone) async throws -> (lists: [ReminderList], tasks: [ReminderTask]) {
        try lock.withLock {
            guard state == .authorized else {
                throw StoreError.notAuthorized(state)
            }
            return (lists, tasks.filter { !$0.done })
        }
    }

    func completeTask(id: String) async throws -> Bool {
        try lock.withLock {
            guard state == .authorized else {
                throw StoreError.notAuthorized(state)
            }
            guard let idx = tasks.firstIndex(where: { $0.id == id }) else {
                throw StoreError.notFound("That reminder is no longer in Apple Reminders.")
            }
            let existing = tasks[idx]
            completedIds.append(id)
            tasks[idx] = ReminderTask(
                id: existing.id,
                title: existing.title,
                note: existing.note,
                dueDay: existing.dueDay,
                dueTime: existing.dueTime,
                dueAtMs: existing.dueAtMs,
                recurring: existing.recurring,
                listId: existing.listId,
                listName: existing.listName,
                done: true
            )
            return existing.recurring
        }
    }

    private func change(_ id: String, _ edit: (ReminderTask) throws -> ReminderTask?) throws {
        try lock.withLock {
            guard state == .authorized else {
                throw StoreError.notAuthorized(state)
            }
            guard let idx = tasks.firstIndex(where: { $0.id == id }) else {
                throw StoreError.notFound("That reminder is no longer in Apple Reminders.")
            }
            if let next = try edit(tasks[idx]) {
                tasks[idx] = next
            } else {
                tasks.remove(at: idx)
            }
        }
    }

    private func copy(_ task: ReminderTask, title: String? = nil, note: String? = nil, dueDay: String?, dueTime: String?, done: Bool? = nil) -> ReminderTask {
        ReminderTask(
            id: task.id,
            title: title ?? task.title,
            note: note ?? task.note,
            dueDay: dueDay,
            dueTime: dueTime,
            dueAtMs: task.dueAtMs,
            recurring: task.recurring,
            listId: task.listId,
            listName: task.listName,
            done: done ?? task.done
        )
    }

    func reopenTask(id: String) async throws {
        try change(id) { copy($0, dueDay: $0.dueDay, dueTime: $0.dueTime, done: false) }
    }

    func updateTask(id: String, title: String?, note: String?, due: DueChange, timeZone: TimeZone) async throws {
        try change(id) { task in
            var day = task.dueDay
            var time = task.dueTime
            if due == .clear {
                day = nil
                time = nil
            } else if case let .set(newDay, newTime) = due {
                day = newDay
                time = newTime
            }
            return copy(task, title: title, note: note, dueDay: day, dueTime: time)
        }
    }

    func removeTask(id: String) async throws {
        try change(id) { _ in nil }
    }

    func createTask(title: String, note: String?, dueDay: String?, dueTime: String?, listId: String?, timeZone: TimeZone) async throws -> ReminderTask {
        try lock.withLock {
            guard state == .authorized else {
                throw StoreError.notAuthorized(state)
            }
            nextId += 1
            let targetList = lists.first(where: { $0.id == listId }) ?? lists.first(where: { $0.isDefault }) ?? lists[0]
            let created = ReminderTask(
                id: "fake-\(nextId)",
                title: title,
                note: note,
                dueDay: dueDay,
                dueTime: dueTime,
                dueAtMs: nil,
                recurring: false,
                listId: targetList.id,
                listName: targetList.name,
                done: false
            )
            createdTitles.append(title)
            tasks.append(created)
            return created
        }
    }
}

final class RemindersHelperTests: XCTestCase {
    func testStatusWithoutRequestReturnsNotAskedWithoutPrompting() async {
        let store = FakeRemindersStore(state: .notDetermined)
        let dispatcher = HelperDispatcher(store: store)

        let res = await dispatcher.dispatch(HelperRequest(cmd: "status", request: false))
        XCTAssertTrue(res.ok)
        XCTAssertEqual(res.state, "not-asked")
        XCTAssertEqual(store.requestCalls, 0)
    }

    func testStatusWithRequestTransitionsAcrossHonestStates() async {
        for target in [AuthState.authorized, AuthState.denied, AuthState.restricted] {
            let store = FakeRemindersStore(state: .notDetermined, nextStateOnRequest: target)
            let dispatcher = HelperDispatcher(store: store)
            let res = await dispatcher.dispatch(HelperRequest(cmd: "status", request: true))
            XCTAssertTrue(res.ok)
            XCTAssertEqual(res.state, target.rawValue)
            XCTAssertEqual(store.requestCalls, 1)
        }
    }

    func testListCompleteCreateAndUnsupportedCommands() async {
        let sample = ReminderTask(
            id: "rem-1",
            title: "Renew passport",
            note: "Check photo",
            dueDay: "2026-12-22",
            dueTime: "09:30",
            dueAtMs: 1_797_931_800_000,
            recurring: false,
            listId: "list-home",
            listName: "Home",
            done: false
        )
        let store = FakeRemindersStore(state: .authorized, tasks: [sample])
        let dispatcher = HelperDispatcher(store: store)

        // List
        let listRes = await dispatcher.dispatch(HelperRequest(cmd: "list", daysAhead: 7, zone: "UTC"))
        XCTAssertTrue(listRes.ok)
        XCTAssertEqual(listRes.lists?.count, 2)
        XCTAssertEqual(listRes.tasks?.count, 1)
        XCTAssertEqual(listRes.tasks?.first?.title, "Renew passport")

        // Create
        let createRes = await dispatcher.dispatch(HelperRequest(
            cmd: "create",
            title: "Buy harbour chart",
            note: "Map shop",
            dueDay: "2026-12-23",
            listId: "list-home"
        ))
        XCTAssertTrue(createRes.ok)
        XCTAssertEqual(createRes.task?.title, "Buy harbour chart")
        XCTAssertEqual(createRes.task?.listName, "Home")
        XCTAssertEqual(createRes.task?.dueDay, "2026-12-23")

        // Create rejects bad date or empty title
        let badDate = await dispatcher.dispatch(HelperRequest(cmd: "create", title: "Bad", dueDay: "2026-02-31"))
        XCTAssertFalse(badDate.ok)
        XCTAssertEqual(badDate.error, "invalid_request")

        // Complete
        let completeRes = await dispatcher.dispatch(HelperRequest(cmd: "complete", id: "rem-1"))
        XCTAssertTrue(completeRes.ok)
        XCTAssertEqual(store.completedIds, ["rem-1"])

        // Complete unknown id -> not_found
        let missing = await dispatcher.dispatch(HelperRequest(cmd: "complete", id: "missing-id"))
        XCTAssertFalse(missing.ok)
        XCTAssertEqual(missing.error, "not_found")

        // Unknown command rejected
        let unknown = await dispatcher.dispatch(HelperRequest(cmd: "delete_all"))
        XCTAssertFalse(unknown.ok)
        XCTAssertEqual(unknown.error, "unsupported_command")
    }

    func testTimesUpdateReopenAndDelete() async {
        let sample = ReminderTask(id: "rem-1", title: "Water the herbs", dueDay: "2026-12-22", listId: "list-home", listName: "Home")
        let store = FakeRemindersStore(state: .authorized, tasks: [sample])
        let dispatcher = HelperDispatcher(store: store)

        let created = await dispatcher.dispatch(HelperRequest(cmd: "create", title: "Ring the mill", dueDay: "2026-12-23", dueTime: "14:00"))
        XCTAssertEqual(created.task?.dueTime, "14:00")
        let timeWithoutDay = await dispatcher.dispatch(HelperRequest(cmd: "create", title: "Bad", dueTime: "14:00"))
        XCTAssertEqual(timeWithoutDay.error, "invalid_request")

        let moved = await dispatcher.dispatch(HelperRequest(cmd: "update", zone: "UTC", id: "rem-1", title: "Water the pots", dueDay: "2026-12-24", dueTime: "08:30"))
        XCTAssertTrue(moved.ok)
        XCTAssertEqual(store.tasks.first?.title, "Water the pots")
        XCTAssertEqual(store.tasks.first?.dueDay, "2026-12-24")
        XCTAssertEqual(store.tasks.first?.dueTime, "08:30")

        let renamed = await dispatcher.dispatch(HelperRequest(cmd: "update", id: "rem-1", title: "Water all the pots"))
        XCTAssertTrue(renamed.ok)
        XCTAssertEqual(store.tasks.first?.dueDay, "2026-12-24", "a change without a date keeps the date")

        let cleared = await dispatcher.dispatch(HelperRequest(cmd: "update", id: "rem-1", clearDue: true))
        XCTAssertTrue(cleared.ok)
        XCTAssertNil(store.tasks.first?.dueDay)

        let badTime = await dispatcher.dispatch(HelperRequest(cmd: "update", id: "rem-1", dueDay: "2026-12-24", dueTime: "25:00"))
        XCTAssertEqual(badTime.error, "invalid_request")

        _ = await dispatcher.dispatch(HelperRequest(cmd: "complete", id: "rem-1"))
        XCTAssertEqual(store.tasks.first?.done, true)
        let reopened = await dispatcher.dispatch(HelperRequest(cmd: "uncomplete", id: "rem-1"))
        XCTAssertTrue(reopened.ok)
        XCTAssertEqual(store.tasks.first?.done, false)

        let removed = await dispatcher.dispatch(HelperRequest(cmd: "delete", id: "rem-1"))
        XCTAssertTrue(removed.ok)
        XCTAssertFalse(store.tasks.contains { $0.id == "rem-1" })
        let gone = await dispatcher.dispatch(HelperRequest(cmd: "delete", id: "rem-1"))
        XCTAssertEqual(gone.error, "not_found")
    }

    /// Only date arithmetic: no store is made and nothing of this Mac is read.
    func testDueComponentsKeepTheTimeAndRefuseNonsense() {
        let utc = TimeZone(identifier: "UTC")!
        XCTAssertEqual(EventKitRemindersStore.dueComponents(day: "2026-12-23", time: "14:05", timeZone: utc)?.minute, 5)
        XCTAssertNil(EventKitRemindersStore.dueComponents(day: "2026-12-23", time: nil, timeZone: utc)?.hour)
        XCTAssertNil(EventKitRemindersStore.dueComponents(day: "2026-02-31", time: "10:00", timeZone: utc))
        XCTAssertNil(EventKitRemindersStore.dueComponents(day: "2026-12-23", time: "9:00", timeZone: utc))
    }

    func testUnixSocketPermissionsPeerCheckRoundTripAndIdleExit() throws {
        // Short temp dir under /tmp so sun_path stays well under macOS 104-byte limit.
        let dir = "/tmp/cp-rem-test-\(UUID().uuidString.prefix(8))"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(atPath: dir) }

        let sockPath = "\(dir)/s"
        let store = FakeRemindersStore(state: .notDetermined)
        let dispatcher = HelperDispatcher(store: store)
        let server = UnixSocketServer(socketPath: sockPath, dispatcher: dispatcher, idleTimeoutSeconds: 0.25)

        let readySem = DispatchSemaphore(value: 0)
        let doneSem = DispatchSemaphore(value: 0)
        var serverErr: Error?

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try server.run(onReady: { readySem.signal() })
            } catch {
                serverErr = error
                readySem.signal()
            }
            doneSem.signal()
        }

        XCTAssertEqual(readySem.wait(timeout: .now() + 2.0), .success)
        XCTAssertNil(serverErr)

        // Verify socket file mode is strictly 0600.
        var st = stat()
        XCTAssertEqual(lstat(sockPath, &st), 0)
        XCTAssertEqual(st.st_mode & 0o777, 0o600)

        // Send a real `status` request over the Unix socket and verify response.
        let reply = try sendSocketLine(sockPath, line: "{\"cmd\":\"status\",\"request\":false}\n")
        let decoded = try JSONDecoder().decode(HelperResponse.self, from: reply)
        XCTAssertTrue(decoded.ok)
        XCTAssertEqual(decoded.state, "not-asked")
        XCTAssertEqual(store.requestCalls, 0)

        // Wait for automatic idle exit (0.25s) and verify socket unlinked cleanly.
        XCTAssertEqual(doneSem.wait(timeout: .now() + 2.0), .success)
        XCTAssertFalse(FileManager.default.fileExists(atPath: sockPath))
    }

    func testInsecureParentDirectoryIsRefused() throws {
        let dir = "/tmp/cp-rem-bad-\(UUID().uuidString.prefix(8))"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
        defer { try? FileManager.default.removeItem(atPath: dir) }

        XCTAssertThrowsError(try UnixSocketServer.validateParentDirectory(for: "\(dir)/s"))
    }

    func testReadOnlyAuthorizationStatusDoesNotPrompt() {
        // Only checks the static read-only TCC status; NEVER requests access or opens the Reminders store.
        let live = EventKitRemindersStore()
        let status = live.authorizationStatus()
        XCTAssertTrue([.notDetermined, .authorized, .denied, .restricted].contains(status))
    }

    private func sendSocketLine(_ path: String, line: String) throws -> Data {
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        XCTAssertGreaterThanOrEqual(fd, 0)
        defer { Darwin.close(fd) }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        withUnsafeMutableBytes(of: &addr.sun_path) { rawBuf in
            rawBuf.initializeMemory(as: UInt8.self, repeating: 0)
            for (i, b) in bytes.enumerated() { rawBuf[i] = b }
        }
        let res = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        XCTAssertEqual(res, 0)

        let payload = Data(line.utf8)
        payload.withUnsafeBytes { raw in
            _ = Darwin.write(fd, raw.baseAddress, payload.count)
        }

        var response = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while true {
            let n = Darwin.read(fd, &buf, buf.count)
            if n <= 0 { break }
            response.append(contentsOf: buf[0..<n])
        }
        return response
    }
}
