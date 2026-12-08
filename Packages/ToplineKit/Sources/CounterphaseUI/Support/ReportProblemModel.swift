// Report a Problem… (owner, 4 December 2026): Help menu and Settings → General → About. One text field, an optional
// reply address, diagnostics and a crash report both off by default, and "Show what's sent" with the exact text.
// Send goes once, from an account the reader sees (the same guarded writer as Share), or opens their mail app with the
// report filled in. Nothing is sent without the press of Send, and nothing goes to a server of ours.
//
// Nothing here logs the report's text.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail

/// A connected account that can send, as the sheet shows it.
public struct ReportAccount: Sendable, Hashable, Identifiable {
    public var id: String
    public var address: String
    public init(id: String, address: String) { self.id = id; self.address = address }
}

/// What the sheet needs. `LiveReportProblemServices` (ReportProblemLive.swift) reads the store and sends; tests pass a fake.
public protocol ReportProblemServices: Sendable {
    /// Accounts that can send from Counterphase, the main one first.
    func accounts() async -> [ReportAccount]
    /// The main connected account's address, for "Your email for a reply". Nil without one.
    func replyAddress() async -> String?
    /// Gathered only when "Include diagnostics" is turned on.
    func diagnostics() async -> ProblemDiagnostics
    /// A Counterphase crash report from the last 7 days, if any (a folder listing only).
    func latestCrash() async -> CrashReportFile?
    /// The crash report's text, scrubbed. Read only when "Attach the last crash report" is turned on.
    func crashText(_ file: CrashReportFile) async -> String?
    /// Sends once from `accountID`; returns nothing on success, throws `ShareSendError` with a plain line otherwise.
    func send(_ request: NewMessageRequest, accountID: String, session: String) async throws
    /// Opens the default mail app on a mailto link. False when nothing opened it.
    @MainActor func openMail(_ url: URL) -> Bool
    /// Shows a scrubbed temporary crash-report file in the Finder, for dragging into the message (never the original).
    @MainActor func reveal(_ url: URL)
}

@MainActor @Observable
public final class ReportProblemModel: Identifiable {
    public enum Phase: Equatable {
        case editing, sending
        /// Sent from this address.
        case sent(from: String)
        /// The mail app has it; the reader sends it from there.
        case handedOff
        case failed(String)
        /// The connection dropped mid-send: it may have gone. Never sent again from this sheet.
        case uncertain(String)
    }

    public let id = UUID()
    var text = ""
    var replyTo = ""
    var showWhatsSent = false
    /// Off by default (owner): nothing is gathered until it is turned on.
    private(set) var includeDiagnostics = false
    private(set) var includeCrash = false
    private(set) var diagnostics: ProblemDiagnostics?
    private(set) var gathering = false
    private(set) var crashFile: CrashReportFile?
    private(set) var crashText: String?
    private(set) var accounts: [ReportAccount] = []
    /// The account it sends from; nil sends through the mail app.
    var accountID: String?
    private(set) var phase: Phase = .editing

    @ObservationIgnored let services: any ReportProblemServices
    /// One per sheet: the writer's journal makes a second send of the same session impossible.
    @ObservationIgnored private let session = "report-" + UUID().uuidString.lowercased()
    @ObservationIgnored private var started = false

    public init(services: any ReportProblemServices) { self.services = services }

    /// Accounts, the reply address and whether a crash report is there. Nothing else is read until asked for.
    func start() async {
        guard !started else { return }
        started = true
        async let accounts = services.accounts()
        async let reply = services.replyAddress()
        async let crash = services.latestCrash()
        self.accounts = await accounts
        accountID = self.accounts.first?.id
        if replyTo.isEmpty { replyTo = await reply ?? "" }
        crashFile = await crash
    }

    func setIncludeDiagnostics(_ on: Bool) async {
        includeDiagnostics = on
        guard on, diagnostics == nil, !gathering else { return }
        gathering = true
        diagnostics = await services.diagnostics()
        gathering = false
    }

    func setIncludeCrash(_ on: Bool) async {
        includeCrash = on
        guard on, crashText == nil, let crashFile else { return }
        crashText = await services.crashText(crashFile) ?? "(The crash report could not be read.)"
    }

    /// Exactly what goes: the text "Show what's sent" shows.
    var draft: ProblemReportDraft {
        ProblemReportDraft(description: text, replyTo: replyTo,
                           diagnostics: includeDiagnostics ? diagnostics : nil,
                           crash: includeCrash ? crashFile.flatMap { f in crashText.map { (f.name, $0) } } : nil)
    }

    /// The body as it will go by the chosen route.
    var preview: String { accountID == nil ? draft.body(crashIncluded: false) : draft.body }

    var sendingAccount: ReportAccount? { accountID.flatMap { id in accounts.first { $0.id == id } } }

    var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var canSend: Bool {
        hasText && phase == .editing && (!includeDiagnostics || diagnostics != nil) && (!includeCrash || crashText != nil)
    }

    func send() async {
        guard canSend else { return }
        let d = draft
        guard let account = sendingAccount else {
            if services.openMail(d.mailtoURL()) {
                if includeCrash, let crashFile, let crashText,
                   let scrubbedURL = try? Self.writeScrubbedCrash(named: crashFile.name, text: crashText) {
                    services.reveal(scrubbedURL)
                }
                phase = .handedOff
            } else {
                phase = .failed("No mail app opened. Write to \(ProblemReport.address) from any mail app.")
            }
            return
        }
        phase = .sending
        do {
            try await services.send(NewMessageRequest(to: [ProblemReport.address], subject: d.subject, plain: d.body),
                                    accountID: account.id, session: session)
            phase = .sent(from: account.address)
        } catch let e as ShareSendError {
            phase = e.uncertain ? .uncertain(e.message) : .failed(e.message)
        } catch {
            phase = .failed("That did not send; nothing left this Mac.")
        }
    }

    /// After a refusal: back to the form (a new attempt may go; nothing was sent).
    func editAgain() { if case .failed = phase { phase = .editing } }

    /// Writes the exact scrubbed crash text to an owner-only temporary file so external-mail handoff never reveals the
    /// raw crash report in ~/Library/Logs/DiagnosticReports (S6, 5 December 2026).
    static func writeScrubbedCrash(named name: String, text: String,
                                   in base: URL = FileManager.default.temporaryDirectory) throws -> URL {
        let dir = base.appendingPathComponent("counterphase-report-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let safeBase = URL(fileURLWithPath: name).deletingPathExtension().lastPathComponent
            .replacingOccurrences(of: "/", with: "-")
        let fileName = (safeBase.isEmpty ? "Counterphase-crash" : safeBase) + "-scrubbed.txt"
        let out = dir.appendingPathComponent(fileName)
        try Data(text.utf8).write(to: out, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: out.path)
        return out
    }
}
