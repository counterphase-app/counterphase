// Report a Problem…: the sheet's model on fake services. Nothing is sent, opened or read from this Mac.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

private final class FakeReportServices: ReportProblemServices, @unchecked Sendable {
    var accountList: [ReportAccount] = [ReportAccount(id: "gmail", address: "reader@example.com")]
    var reply: String? = "reader@example.com"
    var crash: CrashReportFile?
    var sendError: ShareSendError?
    private(set) var diagnosticsAsked = 0
    private(set) var crashRead = 0
    private(set) var sent: [(NewMessageRequest, String, String)] = []
    private(set) var opened: [URL] = []
    private(set) var revealed: [URL] = []

    func accounts() async -> [ReportAccount] { accountList }
    func replyAddress() async -> String? { reply }
    func diagnostics() async -> ProblemDiagnostics {
        diagnosticsAsked += 1
        return ProblemDiagnostics(appVersion: "0.1.0 (12)", macOS: "26.2 (25C56)", macModel: "Mac16,1", accounts: ["Gmail": 1],
                                  problems: ["2026-12-04 10:12 mail send: failed: to someone@example.com"])
    }
    func latestCrash() async -> CrashReportFile? { crash }
    func crashText(_ file: CrashReportFile) async -> String? { crashRead += 1; return "CRASH TEXT" }
    func send(_ request: NewMessageRequest, accountID: String, session: String) async throws {
        if let sendError { throw sendError }
        sent.append((request, accountID, session))
    }
    @MainActor func openMail(_ url: URL) -> Bool { opened.append(url); return true }
    @MainActor func reveal(_ url: URL) { revealed.append(url) }
}

@MainActor @Suite struct ReportProblemTests {
    private let crash = CrashReportFile(url: URL(fileURLWithPath: "/tmp/Counterphase-test.ips"), date: Date(timeIntervalSince1970: 1_800_000_000))

    @Test func diagnosticsAndCrashAreOffByDefaultAndNothingIsGathered() async {
        let s = FakeReportServices()
        s.crash = crash
        let m = ReportProblemModel(services: s)
        await m.start()
        m.text = "The Brief stayed empty."
        #expect(!m.includeDiagnostics && !m.includeCrash)
        #expect(m.crashFile == crash)
        #expect(s.diagnosticsAsked == 0 && s.crashRead == 0)
        #expect(m.draft.diagnostics == nil)
        #expect(!m.preview.contains("Diagnostics") && !m.preview.contains("Crash"))
        #expect(m.replyTo == "reader@example.com")
        #expect(m.accountID == "gmail")
    }

    @Test func sendNeedsText() async {
        let m = ReportProblemModel(services: FakeReportServices())
        await m.start()
        #expect(!m.canSend)
        m.text = "   \n"
        #expect(!m.canSend)
        m.text = "Search found nothing."
        #expect(m.canSend)
    }

    @Test func diagnosticsOnShowExactlyWhatIsSent() async {
        let s = FakeReportServices()
        let m = ReportProblemModel(services: s)
        await m.start()
        m.text = "Archive did nothing."
        await m.setIncludeDiagnostics(true)
        #expect(s.diagnosticsAsked == 1)
        #expect(m.preview.contains("Diagnostics\nCounterphase 0.1.0 (12)"))
        #expect(!m.preview.contains("someone@example.com"))
        await m.send()
        #expect(s.sent.count == 1)
        #expect(s.sent.first?.0.plain == m.preview)
        #expect(s.sent.first?.0.to == [ProblemReport.address])
        #expect(s.sent.first?.0.subject == "Counterphase problem: Archive did nothing.")
        #expect(s.sent.first?.1 == "gmail")
        #expect(m.phase == .sent(from: "reader@example.com"))
    }

    @Test func withoutAnAccountTheMailAppOpensWithTheReport() async throws {
        let s = FakeReportServices()
        s.accountList = []
        s.crash = crash
        let m = ReportProblemModel(services: s)
        await m.start()
        #expect(m.accountID == nil)
        m.text = "Feeds stopped updating."
        await m.setIncludeCrash(true)
        await m.send()
        #expect(s.sent.isEmpty)
        let url = try #require(s.opened.first)
        let body = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "body" }?.value)
        #expect(body.hasPrefix("Feeds stopped updating.\n\nReply to: reader@example.com"))
        #expect(body.contains("Crash report: Counterphase-test.ips, attached by hand."))
        #expect(!body.contains("CRASH TEXT"))
        let revealedURL = try #require(s.revealed.first)
        defer { try? FileManager.default.removeItem(at: revealedURL.deletingLastPathComponent()) }
        #expect(revealedURL != crash.url, "must never reveal the original unscrubbed crash report")
        #expect(revealedURL.lastPathComponent == "Counterphase-test-scrubbed.txt")
        #expect(try String(contentsOf: revealedURL, encoding: .utf8) == "CRASH TEXT")
        #expect(m.phase == .handedOff)
    }

    @Test func aRefusalLetsTheReaderTryAgainAndAnUncertainSendDoesNot() async {
        let s = FakeReportServices()
        s.sendError = ShareSendError("Login refused. Nothing was sent.")
        let m = ReportProblemModel(services: s)
        await m.start()
        m.text = "Something broke."
        await m.send()
        #expect(m.phase == .failed("Login refused. Nothing was sent."))
        m.editAgain()
        #expect(m.phase == .editing)
        s.sendError = ShareSendError("It may have gone.", uncertain: true)
        await m.send()
        #expect(m.phase == .uncertain("It may have gone."))
        #expect(!m.canSend)
    }
}
