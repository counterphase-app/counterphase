// Report a Problem… (owner, 4 December 2026): what the report says and how it is written, kept pure so it can be tested.
// The sheet and the sending live in CounterphaseUI/Support. Nothing here reads mail, feeds, calendars or people.
//
//   - The report is an email to `ProblemReport.address`, sent only when the reader presses Send (their own account) or
//     from their mail app (a mailto link). No server of ours.
//   - Diagnostics are off by default. When on: versions, the Mac model, which areas are on (counts and provider types,
//     never names or addresses) and recent problem lines from the app's own logs, each passed through
//     `DiagnosticRedactor` (emails, links, quoted text and long numbers removed).
//   - A crash report from the last 7 days can be added, off by default; the user name in its paths and any address
//     are removed (`CrashReportText.scrub`).

import Foundation

public enum ProblemReport {
    /// Where reports go.
    public static let address = "hello@counterphase.app"
    /// "or open an issue on GitHub": empty until the repository is public. The link stays hidden while empty.
    public static let issuesURL = ""
    /// How far back a crash report is offered.
    public static let crashWindow: TimeInterval = 7 * 24 * 3600
    /// A crash report is cut after this many characters (the top holds the exception and the crashed thread).
    public static let crashLimit = 60_000
    /// A mail link carries at most this much text; mail apps refuse longer links.
    public static let mailtoLimit = 6_000

    /// "Counterphase problem: <first words>", one line, at most six words and 48 characters of them.
    public static func subject(_ description: String) -> String {
        let words = description.split(whereSeparator: \.isWhitespace).prefix(6).joined(separator: " ")
        var first = words.count > 48 ? String(words.prefix(48)).trimmingCharacters(in: .whitespaces) + "…" : words
        if first.isEmpty { first = "a report" }
        return "\(Brand.name) problem: \(first)"
    }

    /// The GitHub issues link, or nil while `issuesURL` is empty.
    public static var issues: URL? { issuesURL.isEmpty ? nil : URL(string: issuesURL) }
}

// MARK: - Redaction

/// Removes content from a log line: links, email addresses, quoted text, numbers longer than four digits and the user
/// name in home paths. Versions ("26.2", "0.1.0 (1234)"), short codes and fixed words stay.
public enum DiagnosticRedactor {
    private static let rules: [(NSRegularExpression, String)] = {
        func re(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: [.caseInsensitive]) }
        return [
            // Links first, so an address or a number inside one goes with it.
            (re(#"\b[a-z][a-z0-9+.\-]*://[^\s"'<>]+"#), "<link>"),
            (re(#"\bwww\.[^\s"'<>]+"#), "<link>"),
            (re(#"\bmailto:[^\s"'<>]+"#), "<email>"),
            (re(#"[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}"#), "<email>"),
            (re(#"/Users/[^/\s"']+"#), "/Users/<user>"),
            // Quoted text: straight and curly double quotes; single quotes only when they open and close a quote,
            // so "didn't" keeps its apostrophe.
            (re(#""[^"\n]*""#), "<quoted>"),
            (re(#"“[^”\n]*”"#), "<quoted>"),
            (re(#"«[^»\n]*»"#), "<quoted>"),
            (re(#"(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])"#), "<quoted>"),
            (re(#"(?<![\p{L}\p{N}])‘[^’\n]+’(?![\p{L}\p{N}])"#), "<quoted>"),
            (re(#"\d{5,}"#), "<number>"),
        ]
    }()

    public static func redact(_ line: String) -> String {
        var s = line
        for (rule, replacement) in rules {
            s = rule.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: replacement)
        }
        return s.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
    }
}

// MARK: - Diagnostics

/// What "Include diagnostics" adds. Counts and kinds only; `problems` are already redacted.
public struct ProblemDiagnostics: Sendable, Hashable {
    /// "0.1.0 (1234)".
    public var appVersion: String
    /// "26.2 (25C56)".
    public var macOS: String
    /// hw.model, e.g. "Mac16,1".
    public var macModel: String
    /// Mail accounts by provider type, e.g. ["Gmail": 1, "iCloud": 1].
    public var accounts: [String: Int]
    /// "Sorting: GLiNER on this Mac", "Summaries and drafts: Apple Intelligence".
    public var models: [String]
    public var feeds: Int
    /// Feeds whose last fetch failed.
    public var feedsFailing: Int
    /// Other areas that are on, e.g. "Agents: 2", "Task apps: Todoist".
    public var areas: [String]
    /// Recent error and warning lines, oldest first, redacted.
    public var problems: [String]

    public init(appVersion: String, macOS: String, macModel: String, accounts: [String: Int] = [:], models: [String] = [],
                feeds: Int = 0, feedsFailing: Int = 0, areas: [String] = [], problems: [String] = []) {
        self.appVersion = appVersion; self.macOS = macOS; self.macModel = macModel; self.accounts = accounts
        self.models = models; self.feeds = feeds; self.feedsFailing = feedsFailing; self.areas = areas
        self.problems = problems.map(DiagnosticRedactor.redact)
    }

    /// "1 Gmail, 1 iCloud", or "none".
    public var accountsLine: String {
        let parts = accounts.filter { $0.value > 0 }.sorted { $0.key.localizedCaseInsensitiveCompare($1.key) == .orderedAscending }
            .map { "\($0.value) \($0.key)" }
        return parts.isEmpty ? "none" : parts.joined(separator: ", ")
    }

    public var text: String {
        var lines = [
            "\(Brand.name) \(appVersion)",
            "macOS \(macOS)",
            "Mac \(macModel)",
            "Mail accounts: \(accountsLine)",
        ]
        lines += models
        lines.append("Feeds: \(feeds)" + (feedsFailing > 0 ? " (\(feedsFailing) not updating)" : ""))
        lines += areas
        if problems.isEmpty {
            lines.append("Recent problems: none logged")
        } else {
            lines.append("Recent problems:")
            lines += problems.map { "  " + $0 }
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: - The report

/// A crash report found in ~/Library/Logs/DiagnosticReports.
public struct CrashReportFile: Sendable, Hashable {
    public var url: URL
    public var date: Date
    public init(url: URL, date: Date) { self.url = url; self.date = date }
    public var name: String { url.lastPathComponent }
}

public enum CrashReportText {
    /// The user name in paths and any email address removed; cut at `limit` characters.
    public static func scrub(_ text: String, limit: Int = ProblemReport.crashLimit) -> String {
        var s = text
        for (pattern, replacement) in [(#"/Users/[^/\s"']+"#, "/Users/<user>"), (#"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}"#, "<email>")] {
            let re = try! NSRegularExpression(pattern: pattern)
            s = re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: replacement)
        }
        guard s.count > limit else { return s }
        return String(s.prefix(limit)) + "\n… (cut here; the rest is on this Mac)"
    }

    /// The newest Counterphase crash report in `folder` modified within `window` of `now`, if any.
    public static func latest(in folder: URL, now: Date, window: TimeInterval = ProblemReport.crashWindow,
                              fileManager fm: FileManager = .default) -> CrashReportFile? {
        let keys: [URLResourceKey] = [.contentModificationDateKey, .isRegularFileKey]
        guard let files = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles]) else { return nil }
        return files.compactMap { url -> CrashReportFile? in
            let name = url.lastPathComponent
            guard name.hasPrefix(Brand.name), ["ips", "crash"].contains(url.pathExtension.lowercased()),
                  let values = try? url.resourceValues(forKeys: Set(keys)), values.isRegularFile == true,
                  let date = values.contentModificationDate, now.timeIntervalSince(date) <= window, date <= now.addingTimeInterval(60)
            else { return nil }
            return CrashReportFile(url: url, date: date)
        }
        .max { $0.date < $1.date }
    }
}

/// The report as it will be sent: exactly the text "Show what's sent" shows.
public struct ProblemReportDraft: Sendable, Hashable {
    public var description: String
    public var replyTo: String
    /// Nil when "Include diagnostics" is off.
    public var diagnostics: ProblemDiagnostics?
    /// The crash report's name and scrubbed text; nil name when not attached.
    private var crashName: String?
    private var crashText = ""

    public init(description: String, replyTo: String = "", diagnostics: ProblemDiagnostics? = nil, crash: (name: String, text: String)? = nil) {
        self.description = description; self.replyTo = replyTo; self.diagnostics = diagnostics
        self.crashName = crash?.name; self.crashText = crash?.text ?? ""
    }

    public var subject: String { ProblemReport.subject(description) }

    public var body: String { body(crashIncluded: true) }

    /// The body; `crashIncluded` false leaves the crash report's text out (the mail-app route) with a line saying so.
    public func body(crashIncluded: Bool) -> String {
        var parts = [description.trimmingCharacters(in: .whitespacesAndNewlines)]
        let reply = replyTo.trimmingCharacters(in: .whitespacesAndNewlines)
        if !reply.isEmpty { parts.append("Reply to: \(reply)") }
        if let diagnostics { parts.append("Diagnostics\n" + diagnostics.text) }
        if let crashName {
            parts.append(crashIncluded ? "Crash report (\(crashName))\n" + crashText
                                       : "Crash report: \(crashName), attached by hand.")
        }
        return parts.joined(separator: "\n\n") + "\n"
    }

    /// The mail-app route: a mailto link with the subject and the body (the crash report's text is left out; the
    /// reader attaches the file). A body too long for a link is cut with a line saying so.
    public func mailtoURL() -> URL {
        var text = body(crashIncluded: false)
        if text.count > ProblemReport.mailtoLimit {
            text = String(text.prefix(ProblemReport.mailtoLimit)) + "\n… (cut to fit a mail link)\n"
        }
        var c = URLComponents()
        c.scheme = "mailto"
        c.path = ProblemReport.address
        c.queryItems = [URLQueryItem(name: "subject", value: subject), URLQueryItem(name: "body", value: text)]
        // URLComponents leaves "+" and "&" in values alone in some places; mail apps read "+" as a plus, but be exact.
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return c.url!
    }
}
