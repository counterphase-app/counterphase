// Report a Problem… on the real store and Mac. Diagnostics read counts, kinds and versions, and the content-free
// problem lines: the guarded writer's failures (action and fixed reason only; folder names after "->" dropped) and
// this process's own error and fault log entries. Every line goes through `DiagnosticRedactor`.

import AppKit
import EventKit
import Foundation
import GRDB
import OSLog
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

struct LiveReportProblemServices: ReportProblemServices {
    let store: CounterphaseStore
    let sender: (any NewMailSending)?
    let now: @Sendable () -> Date

    /// How many problem lines go, at most, from each source.
    static let problemLimit = 15

    func accounts() async -> [ReportAccount] {
        guard sender != nil else { return [] }
        return ((try? MailAccounts.load(from: store)) ?? []).filter { $0.submission != nil && $0.username.contains("@") }
            .map { ReportAccount(id: $0.id, address: $0.username) }
    }

    func replyAddress() async -> String? {
        ((try? MailAccounts.load(from: store)) ?? []).first { $0.username.contains("@") }?.username
    }

    func diagnostics() async -> ProblemDiagnostics {
        let store = store, now = now()
        let version = AppVersion.text()
        return await Task.detached(priority: .userInitiated) {
            let accounts = (try? MailAccounts.load(from: store)) ?? []
            var byProvider: [String: Int] = [:]
            for a in accounts { byProvider[Self.providerName(a.provider), default: 0] += 1 }
            let feeds = (try? FeedStore(store.db).feeds()) ?? []
            let problems = Self.writeProblems(store: store, since: now.addingTimeInterval(-7 * 24 * 3600))
                + Self.logProblems(since: now.addingTimeInterval(-24 * 3600))
            return ProblemDiagnostics(appVersion: version, macOS: Self.macOS(), macModel: Self.macModel(), accounts: byProvider,
                                      models: Self.models(store: store), feeds: feeds.count,
                                      feedsFailing: feeds.count(where: { $0.error?.isEmpty == false }),
                                      areas: Self.areas(), problems: problems)
        }.value
    }

    func latestCrash() async -> CrashReportFile? {
        let now = now()
        return await Task.detached { CrashReportText.latest(in: Self.diagnosticReports, now: now) }.value
    }

    func crashText(_ file: CrashReportFile) async -> String? {
        await Task.detached {
            guard let data = try? Data(contentsOf: file.url) else { return nil }
            return CrashReportText.scrub(String(decoding: data, as: UTF8.self))
        }.value
    }

    func send(_ request: NewMessageRequest, accountID: String, session: String) async throws {
        guard let sender else { throw ShareSendError("This mail account cannot send from \(Brand.name).") }
        do {
            _ = try await sender.sendNew(request, accountID: accountID, session: session)
        } catch MailWriteError.sendUncertain {
            throw ShareSendError("The connection dropped while sending, so it may have gone. Check Sent before sending again.", uncertain: true)
        } catch let e as MailWriteError {
            throw ShareSendError(LiveMailActions.capitalised(e.description) + ". Nothing was sent.")
        } catch {
            throw ShareSendError("That did not send; nothing left this Mac.")
        }
    }

    @MainActor func openMail(_ url: URL) -> Bool { NSWorkspace.shared.open(url) }

    @MainActor func reveal(_ url: URL) { NSWorkspace.shared.activateFileViewerSelecting([url]) }

    // MARK: Pieces

    /// The real ~/Library/Logs/DiagnosticReports, not the sandbox container's (read-only entitlement for this folder).
    static var diagnosticReports: URL {
        let home = getpwuid(getuid()).flatMap { $0.pointee.pw_dir.map { String(cString: $0) } } ?? NSHomeDirectory()
        return URL(fileURLWithPath: home).appending(path: "Library/Logs/DiagnosticReports", directoryHint: .isDirectory)
    }

    static func providerName(_ p: MailAccount.Provider) -> String {
        switch p {
        case .icloud: "iCloud"
        case .gmail: "Gmail"
        case .outlook: "Outlook"
        case .other: "Other IMAP"
        }
    }

    /// "26.2 (25C56)".
    static func macOS() -> String {
        ProcessInfo.processInfo.operatingSystemVersionString
            .replacingOccurrences(of: "Version ", with: "").replacingOccurrences(of: "Build ", with: "")
    }

    /// hw.model, e.g. "Mac16,1".
    static func macModel() -> String {
        var size = 0
        guard sysctlbyname("hw.model", nil, &size, nil, 0) == 0, size > 0 else { return "unknown" }
        var bytes = [CChar](repeating: 0, count: size)
        guard sysctlbyname("hw.model", &bytes, &size, nil, 0) == 0 else { return "unknown" }
        return String(decoding: bytes.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }

    /// The two model choices by kind. A server's host name is never named (it can be personal).
    static func models(store: CounterphaseStore) -> [String] {
        var out = ["Sorting: " + ClassifierSetting.load(from: store).primary.title]
        if let route = ((try? ModelRouteSetting.load(from: store)) ?? nil)?.route {
            let name: String
            if let title = route.onDeviceTitle { name = title }
            else if route.kind == .openAICompatible { name = route.isLocal ? "a server on this Mac" : "a server elsewhere" }
            else { name = "\(route.providerName) \(DiagnosticRedactor.redact(route.model))" }
            out.append("Summaries and drafts: " + name)
        } else {
            out.append("Summaries and drafts: none")
        }
        return out
    }

    static func areas() -> [String] {
        func status(_ s: EKAuthorizationStatus) -> String {
            switch s {
            case .fullAccess, .authorized: "allowed"
            case .writeOnly: "add only"
            case .notDetermined: "not asked"
            default: "not allowed"
            }
        }
        return ["Calendars: " + status(EKEventStore.authorizationStatus(for: .event)),
                "Reminders: " + status(EKEventStore.authorizationStatus(for: .reminder))]
    }

    /// The guarded writer's failures in the last week: time, action and its fixed reason. Never the account or folder.
    static func writeProblems(store: CounterphaseStore, since: Date) -> [String] {
        let rows = (try? store.db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT ts, action, result FROM write_log WHERE result LIKE 'failed%' AND ts >= ? ORDER BY id DESC LIMIT ?
                """, arguments: [Int(since.timeIntervalSince1970), problemLimit])
        }) ?? []
        return rows.reversed().map { row in
            let ts: Int = row["ts"] ?? 0
            var action: String = row["action"] ?? ""
            // "move->Clients" and "copy<-INBOX" name folders: keep only the verb.
            if let r = action.range(of: "->") ?? action.range(of: "<-") { action = String(action[..<r.lowerBound]) + String(action[r]) + "…" }
            let result: String = row["result"] ?? ""
            return stamp(Date(timeIntervalSince1970: TimeInterval(ts))) + " mail " + action + ": " + result
        }
    }

    /// This process's own error and fault entries (since launch, at most a day back).
    static func logProblems(since: Date) -> [String] {
        guard let log = try? OSLogStore(scope: .currentProcessIdentifier),
              let entries = try? log.getEntries(at: log.position(date: since),
                                                matching: NSPredicate(format: "subsystem BEGINSWITH %@", "dev.mpuricelli")) else { return [] }
        var lines: [String] = []
        for case let e as OSLogEntryLog in entries where e.level == .error || e.level == .fault {
            lines.append(stamp(e.date) + " " + e.category + ": " + e.composedMessage)
            if lines.count > problemLimit * 4 { lines.removeFirst(lines.count - problemLimit) }
        }
        return Array(lines.suffix(problemLimit))
    }

    static func stamp(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm"
        return f.string(from: date)
    }
}

extension CounterphaseRuntime {
    /// Report a Problem…: a sheet on the main window (Help menu), or on Settings (Settings → General → About).
    func makeReportProblem() -> ReportProblemModel {
        ReportProblemModel(services: LiveReportProblemServices(store: store, sender: deps.mailActions as? NewMailSending, now: deps.now))
    }

    /// Help → Report a Problem…. Does nothing while one is open.
    public func reportProblem() {
        guard reporting == nil else { return }
        reporting = makeReportProblem()
    }
}
