import Foundation

/// Wire request over the local Unix domain socket. Accepts ONLY status, list, complete, uncomplete, create, update, delete.
public struct HelperRequest: Codable, Sendable {
    public let cmd: String
    public let request: Bool?
    public let daysAhead: Int?
    public let zone: String?
    public let id: String?
    public let title: String?
    public let note: String?
    public let dueDay: String?
    public let dueTime: String?
    public let clearDue: Bool?
    public let listId: String?

    public init(
        cmd: String,
        request: Bool? = nil,
        daysAhead: Int? = nil,
        zone: String? = nil,
        id: String? = nil,
        title: String? = nil,
        note: String? = nil,
        dueDay: String? = nil,
        dueTime: String? = nil,
        clearDue: Bool? = nil,
        listId: String? = nil
    ) {
        self.cmd = cmd
        self.request = request
        self.daysAhead = daysAhead
        self.zone = zone
        self.id = id
        self.title = title
        self.note = note
        self.dueDay = dueDay
        self.dueTime = dueTime
        self.clearDue = clearDue
        self.listId = listId
    }
}

public struct HelperResponse: Codable, Sendable {
    public let ok: Bool
    public let state: String?
    public let error: String?
    public let message: String?
    public let lists: [ReminderList]?
    public let tasks: [ReminderTask]?
    public let id: String?
    public let recurring: Bool?
    public let task: ReminderTask?

    public static func status(_ state: AuthState) -> HelperResponse {
        HelperResponse(ok: true, state: state.rawValue, error: nil, message: nil, lists: nil, tasks: nil, id: nil, recurring: nil, task: nil)
    }

    public static func fail(_ code: String, message: String, state: AuthState? = nil) -> HelperResponse {
        HelperResponse(ok: false, state: state?.rawValue, error: code, message: message, lists: nil, tasks: nil, id: nil, recurring: nil, task: nil)
    }
}

/// Dispatches the allowed commands (`status`, `list`, `complete`, `uncomplete`, `create`, `update`, `delete`) against a `RemindersStore`.
public final class HelperDispatcher: Sendable {
    private let store: any RemindersStore
    private let nowProvider: @Sendable () -> Date

    public init(store: any RemindersStore, nowProvider: @escaping @Sendable () -> Date = { Date() }) {
        self.store = store
        self.nowProvider = nowProvider
    }

    public func handleLine(_ data: Data) async -> Data {
        let encoder = JSONEncoder()
        let response: HelperResponse
        do {
            let req = try JSONDecoder().decode(HelperRequest.self, from: data)
            response = await dispatch(req)
        } catch {
            response = .fail("invalid_request", message: "Could not read request JSON.")
        }
        var encoded = (try? encoder.encode(response)) ?? Data("{\"ok\":false,\"error\":\"encode\"}".utf8)
        encoded.append(0x0A)
        return encoded
    }

    public func dispatch(_ req: HelperRequest) async -> HelperResponse {
        switch req.cmd {
        case "status":
            let state: AuthState
            if req.request == true {
                state = await store.requestFullAccess()
            } else {
                state = store.authorizationStatus()
            }
            return .status(state)

        case "list":
            let tz = req.zone.flatMap { TimeZone(identifier: $0) } ?? TimeZone.current
            let daysAhead = max(0, min(req.daysAhead ?? 7, 30))
            do {
                let (lists, tasks) = try await store.listTasks(now: nowProvider(), daysAhead: daysAhead, timeZone: tz)
                return HelperResponse(
                    ok: true,
                    state: AuthState.authorized.rawValue,
                    error: nil,
                    message: nil,
                    lists: lists,
                    tasks: tasks,
                    id: nil,
                    recurring: nil,
                    task: nil
                )
            } catch let err as StoreError {
                return mapError(err)
            } catch {
                return .fail("failed", message: "Could not read Apple Reminders.")
            }

        case "complete":
            let rawId = (req.id ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !rawId.isEmpty else {
                return .fail("invalid_request", message: "Missing reminder id.")
            }
            do {
                let recurring = try await store.completeTask(id: rawId)
                return HelperResponse(
                    ok: true,
                    state: AuthState.authorized.rawValue,
                    error: nil,
                    message: nil,
                    lists: nil,
                    tasks: nil,
                    id: rawId,
                    recurring: recurring,
                    task: nil
                )
            } catch let err as StoreError {
                return mapError(err)
            } catch {
                return .fail("failed", message: "Could not complete that reminder.")
            }

        case "uncomplete", "delete":
            let rawId = (req.id ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !rawId.isEmpty else {
                return .fail("invalid_request", message: "Missing reminder id.")
            }
            do {
                if req.cmd == "delete" {
                    try await store.removeTask(id: rawId)
                } else {
                    try await store.reopenTask(id: rawId)
                }
                return done(id: rawId)
            } catch let err as StoreError {
                return mapError(err)
            } catch {
                return .fail("failed", message: "Could not change that reminder.")
            }

        case "update":
            let rawId = (req.id ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !rawId.isEmpty else {
                return .fail("invalid_request", message: "Missing reminder id.")
            }
            let title = req.title?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let title, title.isEmpty {
                return .fail("invalid_request", message: "Give the reminder a title.")
            }
            let tz = req.zone.flatMap { TimeZone(identifier: $0) } ?? TimeZone.current
            let due: DueChange
            if req.clearDue == true {
                due = .clear
            } else if let day = req.dueDay, !day.isEmpty {
                guard EventKitRemindersStore.dueComponents(day: day, time: req.dueTime, timeZone: tz) != nil else {
                    return .fail("invalid_request", message: "Choose a valid due date and time, or leave them blank.")
                }
                due = .set(day: day, time: (req.dueTime?.isEmpty ?? true) ? nil : req.dueTime)
            } else {
                due = .keep
            }
            do {
                try await store.updateTask(
                    id: rawId,
                    title: title.map { String($0.prefix(200)) },
                    note: req.note.map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2000)) },
                    due: due,
                    timeZone: tz
                )
                return done(id: rawId)
            } catch let err as StoreError {
                return mapError(err)
            } catch {
                return .fail("failed", message: "Could not change that reminder.")
            }

        case "create":
            let cleanTitle = (req.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleanTitle.isEmpty else {
                return .fail("invalid_request", message: "Give the reminder a title before adding it.")
            }
            let cappedTitle = String(cleanTitle.prefix(200))
            let cleanNote = req.note?.trimmingCharacters(in: .whitespacesAndNewlines)
            let cappedNote = cleanNote.flatMap { $0.isEmpty ? nil : String($0.prefix(2000)) }
            let dueDay = req.dueDay?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let dueDay, !dueDay.isEmpty, EventKitRemindersStore.parseIsoDay(dueDay, timeZone: TimeZone.current) == nil {
                return .fail("invalid_request", message: "Choose a valid due date (YYYY-MM-DD), or leave it blank.")
            }
            let tz = req.zone.flatMap { TimeZone(identifier: $0) } ?? TimeZone.current
            let dueTime = (req.dueTime?.isEmpty ?? true) ? nil : req.dueTime
            if let dueTime, EventKitRemindersStore.dueComponents(day: dueDay ?? "", time: dueTime, timeZone: tz) == nil {
                return .fail("invalid_request", message: "Choose a valid due time, with a date.")
            }
            do {
                let created = try await store.createTask(
                    title: cappedTitle,
                    note: cappedNote,
                    dueDay: (dueDay?.isEmpty ?? true) ? nil : dueDay,
                    dueTime: dueTime,
                    listId: (req.listId?.isEmpty ?? true) ? nil : req.listId,
                    timeZone: tz
                )
                return HelperResponse(
                    ok: true,
                    state: AuthState.authorized.rawValue,
                    error: nil,
                    message: nil,
                    lists: nil,
                    tasks: nil,
                    id: created.id,
                    recurring: created.recurring,
                    task: created
                )
            } catch let err as StoreError {
                return mapError(err)
            } catch {
                return .fail("failed", message: "Could not add that reminder.")
            }

        default:
            return .fail("unsupported_command", message: "Only status, list, complete, uncomplete, create, update and delete are accepted.")
        }
    }

    private func done(id: String) -> HelperResponse {
        HelperResponse(ok: true, state: AuthState.authorized.rawValue, error: nil, message: nil, lists: nil, tasks: nil, id: id, recurring: nil, task: nil)
    }

    private func mapError(_ err: StoreError) -> HelperResponse {
        switch err {
        case .notAuthorized(let state):
            return .fail("not_authorized", message: "Apple Reminders access is not granted.", state: state)
        case .notFound(let msg):
            return .fail("not_found", message: msg)
        case .invalid(let msg):
            return .fail("invalid_request", message: msg)
        case .failed(let msg):
            return .fail("failed", message: msg)
        }
    }
}
