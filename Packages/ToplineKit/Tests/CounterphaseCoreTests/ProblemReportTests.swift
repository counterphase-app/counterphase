// Report a Problem…: redaction, the report's text and the mail-app link. Synthetic text only.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct ProblemReportTests {
    // MARK: Redaction

    @Test func emailsAreRemoved() {
        let out = DiagnosticRedactor.redact("send failed for sam.example+tag@example.org and mailto:alex@example.net")
        #expect(!out.contains("@"))
        #expect(!out.contains("sam.example"))
        #expect(out.contains("<email>"))
    }

    @Test func linksAreRemoved() {
        let out = DiagnosticRedactor.redact("feed https://news.example.com/rss?id=123456 and www.example.org/path failed")
        #expect(!out.contains("example"))
        #expect(out == "feed <link> and <link> failed")
    }

    @Test func longNumbersAreRemovedAndShortOnesKept() {
        let out = DiagnosticRedactor.redact("uid 1234567 in batch 42 of 2026")
        #expect(out == "uid <number> in batch 42 of 2026")
    }

    @Test func quotedTextIsRemoved() {
        let out = DiagnosticRedactor.redact(#"subject "Dinner on Friday" and 'Lunch plans' and “Board pack” not found"#)
        #expect(out == "subject <quoted> and <quoted> and <quoted> not found")
    }

    @Test func apostrophesAreNotQuotes() {
        #expect(DiagnosticRedactor.redact("couldn't connect, server didn't answer") == "couldn't connect, server didn't answer")
    }

    @Test func homePathsLoseTheUserName() {
        #expect(DiagnosticRedactor.redact("cannot read /Users/someone/Library/x") == "cannot read /Users/<user>/Library/x")
    }

    @Test func versionsAndBuildsAreKept() {
        let line = "Counterphase 0.1.0 (1234) on macOS 26.2 (25C56), Mac16,1, model claude-haiku-5-5"
        #expect(DiagnosticRedactor.redact(line) == line)
    }

    @Test func diagnosticsRedactEveryProblemLine() {
        let d = ProblemDiagnostics(appVersion: "0.1.0 (12)", macOS: "26.2 (25C56)", macModel: "Mac16,1",
                                   problems: [#"2026-12-04 10:12 dispatch: "Secret plan" to someone@example.com at https://example.com 987654"#])
        #expect(d.problems == ["2026-12-04 10:12 dispatch: <quoted> to <email> at <link> <number>"])
        #expect(!d.text.contains("example"))
    }

    // MARK: Diagnostics text

    @Test func accountsAreCountedByTypeOnly() {
        let d = ProblemDiagnostics(appVersion: "0.1.0 (12)", macOS: "26.2 (25C56)", macModel: "Mac16,1",
                                   accounts: ["iCloud": 1, "Gmail": 1], models: ["Sorting: GLiNER on this Mac"], feeds: 12, feedsFailing: 2)
        #expect(d.accountsLine == "1 Gmail, 1 iCloud")
        #expect(d.text.contains("Mail accounts: 1 Gmail, 1 iCloud"))
        #expect(d.text.contains("Feeds: 12 (2 not updating)"))
        #expect(d.text.contains("Sorting: GLiNER on this Mac"))
        #expect(d.text.contains("Recent problems: none logged"))
    }

    // MARK: The report

    @Test func subjectTakesTheFirstWords() {
        #expect(ProblemReport.subject("The Brief stayed empty after I connected a second account") == "Counterphase problem: The Brief stayed empty after I")
        #expect(ProblemReport.subject("  ") == "Counterphase problem: a report")
    }

    @Test func bodyWithoutDiagnosticsIsOnlyWhatWasWritten() {
        let d = ProblemReportDraft(description: "Archive did nothing.\n", replyTo: "reader@example.com")
        #expect(d.body == "Archive did nothing.\n\nReply to: reader@example.com\n")
        #expect(!d.body.contains("Diagnostics"))
    }

    @Test func crashReportIsScrubbedAndCut() {
        let text = CrashReportText.scrub("path /Users/someone/Applications/Counterphase.app owner a@example.com " + String(repeating: "x", count: 100), limit: 80)
        #expect(!text.contains("someone"))
        #expect(!text.contains("a@example.com"))
        #expect(text.hasSuffix("(cut here; the rest is on this Mac)"))
    }

    @Test func latestCrashIsTheNewestCounterphaseReportFromThisWeek() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "problem-report-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func file(_ name: String, daysAgo: Double) throws {
            let url = dir.appending(path: name)
            try Data("{}".utf8).write(to: url)
            try FileManager.default.setAttributes([.modificationDate: now.addingTimeInterval(-daysAgo * 86_400)], ofItemAtPath: url.path)
        }
        try file("Counterphase-old.ips", daysAgo: 9)
        try file("Counterphase-a.ips", daysAgo: 3)
        try file("Counterphase-b.ips", daysAgo: 1)
        try file("OtherApp-c.ips", daysAgo: 0.5)
        #expect(CrashReportText.latest(in: dir, now: now)?.name == "Counterphase-b.ips")
        #expect(CrashReportText.latest(in: dir.appending(path: "missing"), now: now) == nil)
    }

    // MARK: Mail-app fallback

    @Test func mailtoCarriesTheSubjectAndBody() throws {
        let diagnostics = ProblemDiagnostics(appVersion: "0.1.0 (12)", macOS: "26.2 (25C56)", macModel: "Mac16,1", accounts: ["iCloud": 1])
        let draft = ProblemReportDraft(description: "Sync & search stopped = no results + 50% slower", replyTo: "reader@example.com",
                                       diagnostics: diagnostics, crash: ("Counterphase-b.ips", "CRASH TEXT"))
        let url = draft.mailtoURL()
        #expect(url.scheme == "mailto")
        let c = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        #expect(c.path == ProblemReport.address)
        let items = Dictionary(uniqueKeysWithValues: (c.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        #expect(items["subject"] == draft.subject)
        let body = try #require(items["body"])
        #expect(body.hasPrefix("Sync & search stopped = no results + 50% slower\n\nReply to: reader@example.com"))
        #expect(body.contains("Diagnostics\nCounterphase 0.1.0 (12)\nmacOS 26.2 (25C56)\nMac Mac16,1\nMail accounts: 1 iCloud"))
        // The crash report's text is too long for a link: the reader attaches the file.
        #expect(!body.contains("CRASH TEXT"))
        #expect(body.contains("Crash report: Counterphase-b.ips, attached by hand."))
        #expect(!url.absoluteString.contains("+"))
    }

    @Test func mailtoIsCutToFitALink() throws {
        let draft = ProblemReportDraft(description: String(repeating: "word ", count: 3_000))
        let c = try #require(URLComponents(url: draft.mailtoURL(), resolvingAgainstBaseURL: false))
        let body = try #require(c.queryItems?.first { $0.name == "body" }?.value)
        #expect(body.count <= ProblemReport.mailtoLimit + 40)
        #expect(body.hasSuffix("(cut to fit a mail link)\n"))
    }

    @Test func issuesLinkIsHiddenWhileEmpty() {
        #expect(ProblemReport.issuesURL.isEmpty == (ProblemReport.issues == nil))
    }
}
