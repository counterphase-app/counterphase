// Task apps behind one protocol (docs/task-apps.md): Todoist over its unified API v1 with a personal token, and Things 3
// through its URL scheme (add, show) and AppleScript (read Today, complete). Tests use fakes for the HTTP layer and
// for the Things bridge. Network calls happen only on an explicit action, Test, or the Brief's own refresh; the token
// is read from the Keychain per request and never logged.

import Foundation
import CounterphaseCore
import CounterphaseModels
#if os(macOS)
import AppKit
#endif

public struct TaskProject: Sendable, Hashable, Codable, Identifiable {
    public var id: String
    public var name: String
    public var inbox: Bool
    public init(id: String, name: String, inbox: Bool = false) { self.id = id; self.name = name; self.inbox = inbox }
}

/// What a create returned: the line for the preview and, when known, where to open the new task.
public struct TaskCreated: Sendable, Hashable {
    public var message: String
    public var remoteID: String?
    public var openURL: URL?
}

public enum TaskAppError: Error, Sendable, Equatable {
    case missingToken
    case unauthorized
    case rateLimited
    case http(Int)
    case unreadable
    /// The request never left this Mac (offline, host not found…).
    case offline
    /// The connection dropped after the request may have arrived: the task may exist.
    case maybeSent
    case notInstalled
    /// Things is not open; reading it would launch it, which the Brief never does.
    case notRunning
    /// macOS Automation permission was refused (errAEEventNotPermitted, -1743).
    case notAllowed
    case script(Int)
    case invalidID
    case couldNotOpen

    public func message(_ app: TaskAppKind) -> String {
        switch self {
        case .missingToken: "Add your \(app.title) token in Settings → Accounts."
        case .unauthorized: "\(app.title) refused the token. Paste a new one in Settings → Accounts."
        case .rateLimited: "\(app.title) asks us to slow down. Try again in a few minutes."
        case .http(let s): "\(app.title) answered with an error (\(s))."
        case .unreadable: "\(app.title)'s answer could not be read."
        case .offline: "Could not reach \(app.title). Nothing was sent."
        case .maybeSent: "The connection dropped. The task may have been added; check \(app.title) before trying again."
        case .notInstalled: "\(app.title) is not installed on this Mac."
        case .notRunning: "Open \(app.title) to see today's to-dos here."
        case .notAllowed: "Counterphase may not read \(app.title). Allow it in System Settings → Privacy & Security → Automation."
        case .script(let code): "\(app.title) did not answer (\(code))."
        case .invalidID: "That \(app.title) item could not be found."
        case .couldNotOpen: "\(app.title) could not be opened."
        }
    }
}

public protocol TaskAppConnector: Sendable {
    var kind: TaskAppKind { get }
    /// A cheap check, with the line Settings shows ("Connected as Sam · 6 projects").
    func test() async throws -> String
    /// Where a new task can go (Todoist projects). Things takes a typed list name and returns [].
    func projects() async throws -> [TaskProject]
    /// Today's and overdue to-dos.
    func due(calendar: Calendar) async throws -> [DueTask]
    /// Only a `ConfirmedTask` can be created, and only the preview's confirm makes one (TaskAppsModel.swift).
    func create(_ task: ConfirmedTask) async throws -> TaskCreated
    func complete(_ task: DueTask) async throws
    /// The task in its app, or the app's Today when nil.
    func openURL(for task: DueTask?) -> URL?
}

// MARK: - Todoist

/// One HTTP exchange. The app's goes through a pinned ephemeral session (no cookies or cache, no redirect off
/// api.todoist.com); tests answer from fixtures.
public protocol TaskHTTP: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct LiveTaskHTTP: TaskHTTP {
    public static let maxBytes = 2 * 1024 * 1024
    public init() {}
    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url, url.scheme == "https", url.host() == TodoistAPI.base.host() else { throw TaskAppError.unreadable }
        let (data, response) = try await ModelSessions.session(for: TodoistAPI.base).data(for: request)
        guard let http = response as? HTTPURLResponse, data.count <= Self.maxBytes else { throw TaskAppError.unreadable }
        return (data, http)
    }
}

public struct TodoistConnector: TaskAppConnector {
    public let kind = TaskAppKind.todoist
    let http: any TaskHTTP
    let token: @Sendable () throws -> String?
    /// Whether the Todoist desktop app is installed (Open uses todoist:// then, else the web app).
    let hasApp: @Sendable () -> Bool

    public init(http: any TaskHTTP = LiveTaskHTTP(), token: @escaping @Sendable () throws -> String?,
                hasApp: @escaping @Sendable () -> Bool = { false }) {
        self.http = http; self.token = token; self.hasApp = hasApp
    }

    func bearer() throws -> String {
        guard let t = try? token(), !t.isEmpty else { throw TaskAppError.missingToken }
        return t
    }

    /// Sends and classifies. `create` says whether a dropped connection may have delivered the request.
    func perform(_ request: URLRequest, create: Bool = false) async throws -> Data {
        let data: Data, response: HTTPURLResponse
        do {
            (data, response) = try await http.send(request)
        } catch let e as TaskAppError {
            throw e
        } catch let e as URLError {
            throw (!create || Self.neverLeft.contains(e.code)) ? TaskAppError.offline : TaskAppError.maybeSent
        } catch {
            throw create ? TaskAppError.maybeSent : TaskAppError.offline
        }
        switch response.statusCode {
        case 200..<300: return data
        case 401, 403: throw TaskAppError.unauthorized
        case 404: throw TaskAppError.invalidID
        case 429: throw TaskAppError.rateLimited
        default: throw TaskAppError.http(response.statusCode)
        }
    }

    static let neverLeft: Set<URLError.Code> = [
        .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .badURL, .unsupportedURL,
        .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
        .serverCertificateHasUnknownRoot, .appTransportSecurityRequiresSecureConnection, .dataNotAllowed, .internationalRoamingOff,
    ]

    public func test() async throws -> String {
        let t = try bearer()
        let user = try JSONDecoder().decode(TodoistAPI.User.self, from: try await perform(TodoistAPI.userRequest(token: t)))
        let count = (try? await projects().count) ?? 0
        let first = user.fullName?.split(separator: " ").first.map(String.init) ?? ""
        let who = first.isEmpty ? "Connected" : "Connected as \(first)"
        return count > 0 ? "\(who) · \(count) project\(count == 1 ? "" : "s")" : who
    }

    /// Every project, following cursors (at most five pages).
    public func projects() async throws -> [TaskProject] {
        let t = try bearer()
        var out: [TaskProject] = [], cursor: String?
        for _ in 0..<5 {
            let page: TodoistAPI.Page<TodoistAPI.Project>
            do { page = try TodoistAPI.decodePage(try await perform(TodoistAPI.projectsRequest(token: t, cursor: cursor)), as: TodoistAPI.Project.self) }
            catch is DecodingError { throw TaskAppError.unreadable }
            out += page.results.map { TaskProject(id: $0.id, name: $0.name, inbox: $0.inboxProject ?? false) }
            guard let next = page.nextCursor, !next.isEmpty else { break }
            cursor = next
        }
        return out.sorted { a, b in a.inbox != b.inbox ? a.inbox : a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending }
    }

    public func due(calendar: Calendar) async throws -> [DueTask] {
        let t = try bearer()
        var tasks: [TodoistAPI.Task] = [], cursor: String?
        for _ in 0..<2 {          // up to 400 due tasks; the Brief shows a handful
            let page: TodoistAPI.Page<TodoistAPI.Task>
            do { page = try TodoistAPI.decodePage(try await perform(TodoistAPI.dueRequest(token: t, cursor: cursor)), as: TodoistAPI.Task.self) }
            catch is DecodingError { throw TaskAppError.unreadable }
            tasks += page.results.filter { $0.checked != true }
            guard let next = page.nextCursor, !next.isEmpty else { break }
            cursor = next
        }
        let projectIDs = Set(tasks.compactMap(\.projectID))
        let names = projectIDs.isEmpty ? [:] : Dictionary(((try? await projects()) ?? []).map { ($0.id, $0.inbox ? "Inbox" : $0.name) },
                                                          uniquingKeysWith: { a, _ in a })
        return tasks.map { TodoistAPI.dueTask($0, projects: names, calendar: calendar) }
    }

    /// Sent once. Todoist v1 takes no idempotency key, so a create is never retried by the app.
    public func create(_ task: ConfirmedTask) async throws -> TaskCreated {
        let t = try bearer()
        let data = try await perform(try TodoistAPI.createRequest(task.draft, token: t), create: true)
        let created = try? JSONDecoder().decode(TodoistAPI.Task.self, from: data)
        let id = created?.id
        return TaskCreated(message: "Added to Todoist", remoteID: id,
                           openURL: id.flatMap { hasApp() ? TodoistAPI.appURL(taskID: $0) : nil } ?? (hasApp() ? TodoistAPI.appTodayURL : TodoistAPI.webTodayURL))
    }

    public func complete(_ task: DueTask) async throws {
        let t = try bearer()
        guard let r = TodoistAPI.closeRequest(id: task.remoteID, token: t) else { throw TaskAppError.invalidID }
        _ = try await perform(r)
    }

    public func openURL(for task: DueTask?) -> URL? {
        guard hasApp() else { return TodoistAPI.webTodayURL }
        return task.flatMap { TodoistAPI.appURL(taskID: $0.remoteID) } ?? TodoistAPI.appTodayURL
    }
}

// MARK: - Things

/// What the Things connector needs from the Mac. The live one uses NSWorkspace and NSAppleScript; tests record.
public protocol ThingsBridge: Sendable {
    func isInstalled() -> Bool
    func isRunning() -> Bool
    /// Opens a things:/// URL without bringing Things forward.
    func open(_ url: URL) async -> Bool
    /// Runs an AppleScript and returns its text result. Throws `TaskAppError.notAllowed` for a refused Automation
    /// permission and `.script(code)` otherwise.
    func run(_ source: String) async throws -> String
}

public struct ThingsConnector: TaskAppConnector {
    public let kind = TaskAppKind.things
    let bridge: any ThingsBridge

    public init(bridge: any ThingsBridge) { self.bridge = bridge }

    /// Test is an explicit click, so it may open Things; this is also when macOS asks the Automation question.
    public func test() async throws -> String {
        guard bridge.isInstalled() else { throw TaskAppError.notInstalled }
        let n = Int(try await bridge.run(ThingsScript.test).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        return "Connected · \(n) to-do\(n == 1 ? "" : "s") in Today"
    }

    public func projects() async throws -> [TaskProject] { [] }

    /// Never launches Things: when it is not open, the Brief keeps what it read last.
    public func due(calendar: Calendar) async throws -> [DueTask] {
        guard bridge.isInstalled() else { throw TaskAppError.notInstalled }
        guard bridge.isRunning() else { throw TaskAppError.notRunning }
        return ThingsScript.parse(try await bridge.run(ThingsScript.today))
    }

    /// things:///add. Things returns the new id only through an x-callback to a URL scheme of ours, which the app does
    /// not register yet, so the to-do is opened from Things' Inbox or list.
    public func create(_ task: ConfirmedTask) async throws -> TaskCreated {
        guard bridge.isInstalled() else { throw TaskAppError.notInstalled }
        guard let url = ThingsURL.add(task.draft) else { throw TaskAppError.unreadable }
        guard await bridge.open(url) else { throw TaskAppError.couldNotOpen }
        return TaskCreated(message: "Sent to Things", remoteID: nil, openURL: ThingsURL.today)
    }

    public func complete(_ task: DueTask) async throws {
        guard let script = ThingsScript.complete(id: task.remoteID) else { throw TaskAppError.invalidID }
        guard bridge.isRunning() else { throw TaskAppError.notRunning }
        _ = try await bridge.run(script)
    }

    public func openURL(for task: DueTask?) -> URL? { task.flatMap { ThingsURL.show(id: $0.remoteID) } ?? ThingsURL.today }
}

#if os(macOS)
/// NSWorkspace for the URL scheme; NSAppleScript on one serial queue (one script at a time, off the main thread).
public final class LiveThingsBridge: ThingsBridge, @unchecked Sendable {
    private let queue = DispatchQueue(label: "counterphase.things-script")
    public init() {}

    public func isInstalled() -> Bool { NSWorkspace.shared.urlForApplication(withBundleIdentifier: ThingsURL.bundleID) != nil }
    public func isRunning() -> Bool { !NSRunningApplication.runningApplications(withBundleIdentifier: ThingsURL.bundleID).isEmpty }

    public func open(_ url: URL) async -> Bool {
        await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            let c = NSWorkspace.OpenConfiguration()
            c.activates = false
            DispatchQueue.main.async {
                NSWorkspace.shared.open(url, configuration: c) { _, error in done.resume(returning: error == nil) }
            }
        }
    }

    public func run(_ source: String) async throws -> String {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<String, Error>) in
            queue.async {
                var info: NSDictionary?
                let script = NSAppleScript(source: source)
                let result = script?.executeAndReturnError(&info)
                if let info {
                    let code = (info[NSAppleScript.errorNumber] as? Int) ?? -1
                    done.resume(throwing: code == -1743 ? TaskAppError.notAllowed : code == -600 ? TaskAppError.notRunning : TaskAppError.script(code))
                } else {
                    done.resume(returning: result?.stringValue ?? "")
                }
            }
        }
    }
}
#endif
