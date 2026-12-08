// "Needs a hand" in the side panel (docs/proposals/2026-12-03-right-panel-fable.md, slice 1; owner's decision of
// 3 December 2026). Code decides what is wrong and which fix is offered; nothing here asks a model or the network. It
// reads state the app already holds (the last sync's reports, the last summary request, the model chip, EventKit
// permissions, agent checks) and sorts every state into a class before anything is drawn:
//   - self-healing (the app is already retrying: one failed sync, a rate limit, no network): never a card;
//   - needs you (only the person can fix it: a refused password or key, no credit, a refused permission): one card each;
//   - degraded (a fallback carries on: rules sort while the sorting model is missing): one card saying what still works.
// One cause, one card: offline is one line, and a dead key is one card however many features fail on it. Something
// never set up never gets a card.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineCore

public enum HealthClass: String, Sendable, Hashable {
    case needsYou, degraded
}

/// What a fix pill does. The shell carries it out (ExtrasModel.perform).
public enum HealthFix: Hashable, Sendable {
    case settings(SettingsPane)
    case syncNow
    case retrySummaries
    case downloadSorter
    /// Download (or resume) the built-in assistant model.
    case downloadAssistant
    case systemSettings(URL)
    /// An outside page (a provider's billing or key page). Opens in the browser.
    case web(URL)
}

public struct HealthAction: Hashable, Sendable {
    public var label: String
    public var help: String
    public var fix: HealthFix
    public init(_ label: String, help: String, fix: HealthFix) { self.label = label; self.help = help; self.fix = fix }
}

/// One card.
public struct HealthIssue: Identifiable, Hashable, Sendable {
    /// The cause: one card per cause ("mail.login:icloud", "assistant.credit").
    public var id: String
    public var kind: HealthClass
    public var symbol: String
    /// The fact: "iCloud mail stopped".
    public var title: String
    /// A short plain why.
    public var why: String
    public var actions: [HealthAction]
    /// Evidence for the hover: what was seen, when, how often. Never shown on the face.
    public var evidence: String
}

/// A row in "Everything's connected", read-only.
public struct HealthConnection: Identifiable, Hashable, Sendable {
    public enum State: Hashable, Sendable { case ok, waiting, attention }
    public var id: String
    public var name: String
    public var detail: String
    public var state: State
    public var pane: SettingsPane
    public var help: String
}

/// One mail account as the last syncs left it.
public struct MailAccountHealth: Hashable, Sendable {
    public var id: String
    public var name: String
    /// Syncs in a row that failed; 0 after a good one.
    public var failures: Int
    public var failingSince: Date?
    /// The account-level error of the last failed sync, as fixed text.
    public var lastError: String?
    public var lastSynced: Date?
    /// Signs in with OAuth (Outlook): there is no app password, and a refused token is often a passing refusal.
    public var oauth: Bool
    public init(id: String, name: String, failures: Int = 0, failingSince: Date? = nil, lastError: String? = nil, lastSynced: Date? = nil,
                oauth: Bool = false) {
        self.id = id; self.name = name; self.failures = failures; self.failingSince = failingSince; self.lastError = lastError
        self.lastSynced = lastSynced; self.oauth = oauth
    }
}

/// Why a mail sync failed, from its fixed text.
public enum MailFailure: Equatable, Sendable {
    case passwordMissing, loginRefused, connection, busy

    public static func classify(_ text: String) -> MailFailure {
        let t = text.lowercased()
        if t.contains(MailSyncError.missingPassword.description.lowercased()) || t.contains("needs a password") { return .passwordMissing }
        if t.contains(MailSyncError.busy.description.lowercased()) { return .busy }
        let refused = ["unauthorised", "unauthorized", "authenticationfailed", "authentication failed", "invalid credentials",
                       "login failed", "login refused", "refused the login", "password login", "incorrect password", "not accepted"]
        return refused.contains(where: t.contains) ? .loginRefused : .connection
    }

    /// A sync error for the sidebar's foot and onboarding's Ready step: a Swift error's printed form
    /// (`unauthorised("IMAP authentication failed.")`) becomes a few plain words; what leads it ("icloud: ") and text
    /// that is already plain stay as they are. The stored text is untouched, since `classify` reads it.
    public static func plain(_ text: String) -> String {
        let cases: [(String, String)] = [
            ("unauthorised(", "the server refused the login"), ("transient(", "the mail server did not answer"),
            ("invalidResponse(", "the mail server sent an answer that could not be read"),
            ("permissionDenied(", "the mail server did not allow that"), ("unsupported(", "the mail server cannot do that"),
            ("notConnected", "not connected"),
        ]
        for (dump, words) in cases {
            if let r = text.range(of: dump) { return String(text[..<r.lowerBound]) + words }
        }
        return text
    }
}

/// Why the last assistant request failed. Typed at the failure; the string form is a fallback for stored text.
public enum AssistantFailure: Equatable, Sendable, Hashable {
    case keyMissing, keyRefused, noCredit, rateLimited, offline, consent(String), other

    public init(_ error: any Error) {
        switch error {
        case ModelError.missingAPIKey: self = .keyMissing
        case ModelError.rateLimited: self = .rateLimited
        case ModelError.transport: self = .offline
        case ModelError.http(let status, let message):
            if status == 401 || status == 403 { self = .keyRefused }
            else if status == 402 || status == 429 { self = .noCredit }      // 429 here is a used-up quota (HTTP.swift)
            else if Self.mentionsCredit(message) { self = .noCredit }
            else if status >= 500 { self = .rateLimited }                     // the provider's own trouble: it passes
            else { self = .other }
        case ModelRouteError.consentRequired(let host): self = .consent(host)
        case let u as URLError where [.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost,
                                      .cannotConnectToHost, .dnsLookupFailed].contains(u.code):
            self = .offline
        default: self = Self.classify(String(describing: error))
        }
    }

    static func mentionsCredit(_ text: String) -> Bool {
        let t = text.lowercased()
        return ["credit", "quota", "billing", "balance", "payment required"].contains(where: t.contains)
    }

    /// From the stored line ("last request failed: http(status: 401, …)").
    public static func classify(_ text: String) -> AssistantFailure {
        let t = text.lowercased()
        if t.contains("missingapikey") || t.contains("no api key") { return .keyMissing }
        if t.contains("consent needed for ") {
            return .consent(String(text[text.range(of: "consent needed for ", options: .caseInsensitive)!.upperBound...]).trimmingCharacters(in: .whitespaces))
        }
        if t.contains("ratelimited") || t.contains("rate limit") { return .rateLimited }
        if t.contains("status: 401") || t.contains("status: 403") || t.contains("invalid api key") || t.contains("invalid x-api-key")
            || t.contains("incorrect api key") { return .keyRefused }
        if t.contains("status: 402") || t.contains("status: 429") || mentionsCredit(t) { return .noCredit }
        if t.contains("transport") || t.contains("offline") || t.contains("not connected to the internet") || t.contains("timed out") {
            return .offline
        }
        return .other
    }

    /// Passes by itself: never a card.
    public var selfHealing: Bool { self == .rateLimited || self == .offline }

    /// The reader's line where a summary would be, after a request that failed this way: what happened and what to
    /// do, so an open mail never says "Summarising…" for ever. `local`: the model runs on this Mac (a server such
    /// as Ollama or LM Studio), so "not reached" means the server is not running.
    public func noSummary(local: Bool) -> String {
        switch self {
        case .keyMissing: "No summary: the assistant has no API key. Add one in Settings → AI & Usage."
        case .keyRefused: "No summary: the assistant's API key was refused. Check it in Settings → AI & Usage."
        case .noCredit: "No summary: the assistant's provider is out of credit. Add credit, or choose another model in Settings → AI & Usage."
        case .rateLimited: "No summary yet: the assistant is busy. It is asked again at the next sync."
        case .offline:
            local ? "No summary yet: the model on this Mac did not answer. Is its server (Ollama, LM Studio) running?"
                  : "No summary yet: the assistant could not be reached. It is asked again at the next sync."
        case .consent(let host): "No summary: Counterphase needs your yes before sending text to \(host.isEmpty ? "this address" : host). See Settings → AI & Usage."
        case .other: "No summary: the assistant's last answer failed. It is asked again at the next sync."
        }
    }
}

/// What the reader shows where a summary will go, and whether the working dots run. The dots mean a model is at work
/// or about to be; when nothing is coming, the line says why instead.
public enum SummaryWait {
    public static let working = "Summarising on this Mac…"
    public static let preparing = "Preparing on-device model…"
    public static let notSetUp = "No summary yet: the on-device model is not ready. Finish its setup in Settings → AI & Usage."

    /// - Parameters:
    ///   - summarising: a request for this mail is running now.
    ///   - preparing: the route is on this Mac and has nothing to run yet.
    ///   - onDeviceComing: that model is on its way (downloading, or Apple preparing it) without anyone acting.
    ///   - note: why no summary is coming (no model chosen, the last request failed); nil while one can.
    public static func line(summarising: Bool, preparing: Bool, onDeviceComing: Bool, note: String?) -> (text: String, working: Bool) {
        if preparing { return onDeviceComing ? (Self.preparing, true) : (notSetUp, false) }
        if summarising { return (working, true) }
        if let note { return (note, false) }
        return (working, true)
    }
}

/// An on-device assistant that is chosen, has nothing to run, and will not get there by itself (OnDeviceSetup.waitsOn).
public enum OnDeviceWait: Hashable, Sendable {
    /// "Download later": the built-in model was never downloaded.
    case notDownloaded
    /// A download that was paused, or stopped part way before the app was quit.
    case paused
    /// The download failed; the reason in plain words (ModelDownloadError.message).
    case failed(String)
    /// Apple Intelligence is switched off, and this Mac cannot run the built-in model.
    case appleOff
}

public struct AgentHealth: Hashable, Sendable {
    public var id: String
    public var name: String
    /// The last check: nil before one.
    public var ok: Bool?
    public var checked: Date?
    public init(id: String, name: String, ok: Bool?, checked: Date?) { self.id = id; self.name = name; self.ok = ok; self.checked = checked }
}

/// Everything the report reads. The runtime and the shell fill it; tests build it directly.
public struct HealthInputs: Sendable, Equatable {
    public var now: Date
    /// Times on the cards ("No new mail since 10:42") are in the app's time zone.
    public var timeZone: TimeZone = .current
    /// The Mac has no network path.
    public var offline = false
    public var mail: [MailAccountHealth] = []
    /// "Unread mail became read during a sync" (the menu foot's red text).
    public var faults: [String] = []
    /// The assistant route's name, nil when none is set up ("none").
    public var assistant: String?
    /// Why the configured route could not be built, when it could not.
    public var assistantRouteProblem: String?
    /// The last failed summary request (`CounterphaseRuntime.summaryError`) and its typed cause.
    public var summaryError: String?
    public var assistantFailure: AssistantFailure?
    /// The on-device assistant waits on the person (a download put off, paused or failed; Apple Intelligence off).
    public var onDevice: OnDeviceWait?
    /// The assistant model's backups (`ModelHealth.shared.status`): nil while the assistant model answers. A card only
    /// when every model failed; never while a backup answers.
    public var fallback: ModelFallbackStatus?
    public var sorter: ModelChip?
    public var reminders: EventKitPermission?
    public var calendar: EventKitPermission?
    public var agents: [AgentHealth] = []
    public var feeds = 0
    public init(now: Date) { self.now = now }
}

public struct HealthReport: Sendable, Equatable {
    /// Needs-you cards first, then degraded, each in the order found.
    public var issues: [HealthIssue] = []
    /// One line instead of cards.
    public var offline = false
    public var connections: [HealthConnection] = []

    /// The coral dot on the title-strip button.
    public var needsHand: Bool { issues.contains { $0.kind == .needsYou } }

    /// A failed connection becomes a card when it lasts: three syncs in a row, or half an hour.
    public static let mailFailuresBeforeCard = 3
    public static let mailMinutesBeforeCard: TimeInterval = 30 * 60
    /// An OAuth sign-in refused this many syncs in a row (each already retried with a fresh token) becomes a card.
    public static let oauthRefusalsBeforeCard = 3

    static let remindersPrivacy = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders")!
    static let calendarPrivacy = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")!

    public static func build(_ i: HealthInputs) -> HealthReport {
        var r = HealthReport()
        r.offline = i.offline
        let time = DateFormatter()
        time.locale = Locale(identifier: "en_GB")
        time.dateFormat = "HH:mm"
        time.timeZone = i.timeZone
        func since(_ d: Date?) -> String { d.map { "No new mail since \(time.string(from: $0))." } ?? "No mail has arrived from it yet." }

        // Mail, one card per account at most.
        for a in i.mail where a.failures > 0 {
            let cause = MailFailure.classify(a.lastError ?? "")
            let evidence = "\(a.failures) failed \(a.failures == 1 ? "sync" : "syncs") in a row"
                + (a.failingSince.map { " since \(time.string(from: $0))" } ?? "") + (a.lastError.map { ". Last: \(String($0.prefix(120)))" } ?? "")
            switch cause {
            case .busy: continue
            case .passwordMissing:
                r.issues.append(HealthIssue(id: "mail.password:" + a.id, kind: .needsYou, symbol: "envelope.badge.shield.half.filled",
                    title: "\(a.name) mail stopped", why: since(a.lastSynced) + " Its password is not on this Mac any more.",
                    actions: [HealthAction("Add the password", help: "Open Settings → Accounts to enter it again", fix: .settings(.accounts))],
                    evidence: evidence))
            case .loginRefused where a.oauth:
                // The sync already retried once with a refreshed token. Microsoft's IMAP sometimes refuses a good token
                // for a sync or two (after the Mac wakes, say) and takes it again minutes later, so one refusal is not
                // a card (6 December 2026: "Outlook mail stopped … an app password may have changed" after one).
                guard a.failures >= oauthRefusalsBeforeCard else { continue }
                r.issues.append(HealthIssue(id: "mail.login:" + a.id, kind: .needsYou, symbol: "envelope.badge.shield.half.filled",
                    title: "\(a.name) mail stopped", why: since(a.lastSynced) + " The server keeps refusing the sign-in; sign in to the account again.",
                    actions: [HealthAction("Sign in again", help: "Open Settings → Accounts to sign in again", fix: .settings(.accounts)),
                              HealthAction("Try again", help: "Check mail now", fix: .syncNow)],
                    evidence: evidence))
            case .loginRefused:
                r.issues.append(HealthIssue(id: "mail.login:" + a.id, kind: .needsYou, symbol: "envelope.badge.shield.half.filled",
                    title: "\(a.name) mail stopped", why: since(a.lastSynced) + " The server refused the password; an app password may have changed.",
                    actions: [HealthAction("Sign in again", help: "Open Settings → Accounts to enter a new password", fix: .settings(.accounts)),
                              HealthAction("Try again", help: "Check mail now", fix: .syncNow)],
                    evidence: evidence))
            case .connection:
                guard !i.offline else { continue }        // offline is one line, not a card per account
                let lasting = a.failures >= mailFailuresBeforeCard
                    || (a.failingSince.map { i.now.timeIntervalSince($0) >= mailMinutesBeforeCard } ?? false)
                guard lasting else { continue }           // self-healing: the scheduler tries again
                r.issues.append(HealthIssue(id: "mail.connection:" + a.id, kind: .needsYou, symbol: "envelope.badge",
                    title: "\(a.name) mail is not updating", why: since(a.lastSynced) + " Its server has not answered for a while.",
                    actions: [HealthAction("Try again", help: "Check mail now", fix: .syncNow),
                              HealthAction("Settings", help: "Open Settings → Accounts", fix: .settings(.accounts))],
                    evidence: evidence))
            }
        }
        if !i.faults.isEmpty {
            r.issues.append(HealthIssue(id: "mail.fault", kind: .needsYou, symbol: "envelope.open.badge.clock",
                title: "Unread mail became read", why: "During a sync some unread mail was marked read. Counterphase never does this; please check the mailbox.",
                actions: [HealthAction("Mail settings", help: "Open Settings → Mail", fix: .settings(.mail))],
                evidence: i.faults.joined(separator: " ")))
        }

        // The assistant: an on-device model that waits on you, else the route that could not be built, else the last
        // failed request. One card.
        if let wait = i.onDevice {
            r.issues.append(onDeviceIssue(wait))
        } else if let name = i.assistant {
            let failure: AssistantFailure? = i.assistantRouteProblem.map { AssistantFailure.classify($0) }
                ?? i.assistantFailure ?? i.summaryError.map(AssistantFailure.classify)
            let evidence = i.assistantRouteProblem ?? i.summaryError.map { String($0.prefix(160)) } ?? ""
            let models = HealthAction("Models", help: "Open Settings → AI & Usage", fix: .settings(.models))
            let retry = HealthAction("Try again", help: "Ask for the summaries again", fix: .retrySummaries)
            switch failure {
            case nil, .rateLimited?, .offline?: break
            case .keyMissing?:
                r.issues.append(HealthIssue(id: "assistant.key", kind: .needsYou, symbol: "key", title: "Summaries need a key",
                    why: "\(name) has no API key on this Mac, so summaries and drafts wait.", actions: [models], evidence: evidence))
            case .keyRefused?:
                r.issues.append(HealthIssue(id: "assistant.key", kind: .needsYou, symbol: "key", title: "\(name) refused the key",
                    why: "The API key was turned down, so summaries and drafts have stopped. It may have been revoked or mistyped.",
                    actions: [models, retry], evidence: evidence))
            case .noCredit?:
                r.issues.append(HealthIssue(id: "assistant.credit", kind: .needsYou, symbol: "creditcard", title: "\(name) is out of credit",
                    why: "The provider stopped answering until more credit is added, so summaries and drafts have stopped.",
                    actions: [models, retry], evidence: evidence))
            case .consent(let host)?:
                r.issues.append(HealthIssue(id: "assistant.consent", kind: .needsYou, symbol: "hand.raised", title: "Allow the assistant",
                    why: "Counterphase needs your yes before sending text to \(host.isEmpty ? "this address" : host).", actions: [models],
                    evidence: evidence))
            case .other?:
                r.issues.append(HealthIssue(id: "assistant.failed", kind: .degraded, symbol: "sparkles", title: "Summaries paused",
                    why: "The last request to \(name) failed. Mail still sorts; summaries resume when a request works.",
                    actions: [retry, models], evidence: evidence))
            }
        }
        // Backups (docs/proposals/2026-12-07-backup-models.md): nothing while one answers. When every model failed, the
        // primary's card (if any) says so; otherwise one quiet card. Offline is the one line, not a card.
        if let fallback = i.fallback, fallback.allFailed {
            if let index = r.issues.firstIndex(where: { $0.id.hasPrefix("assistant.") }) {
                r.issues[index].why += " The backups did not answer either."
            } else if !i.offline {
                r.issues.append(HealthIssue(id: "assistant.fallback", kind: .degraded, symbol: "sparkles", title: "No model is answering",
                    why: "The assistant model and its backups all failed. Summaries resume when one answers.",
                    actions: [HealthAction("Models", help: "Open Settings → AI & Usage", fix: .settings(.models))],
                    evidence: fallback.line(timeZone: i.timeZone)))
            }
        }

        // The sorting model: degraded while rules sort, needs you when its download failed.
        if let chip = i.sorter {
            switch chip.state {
            case .failed(let why):
                r.issues.append(HealthIssue(id: "sorter", kind: .needsYou, symbol: "arrow.down.circle", title: "The sorting model did not download",
                    why: "Rules are sorting your mail meanwhile. The download can be tried again.",
                    actions: [HealthAction("Try again", help: "Download the sorting model again", fix: .downloadSorter), HealthAction("Models", help: "Open Settings → AI & Usage", fix: .settings(.models))],
                    evidence: why))
            // Not downloaded is a choice, not a fault (Marc, 3 December 2026): no card; the connections list says so.
            case .needsDownload, .ready, .downloading: break
            }
        }

        // Permissions that were refused (never asked: no card).
        if i.reminders == .denied {
            r.issues.append(HealthIssue(id: "permission.reminders", kind: .needsYou, symbol: "checklist", title: "Reminders is closed to Counterphase",
                why: "Agenda and Someday cannot read your reminders until access is allowed.",
                actions: [HealthAction("Open System Settings", help: "Privacy & Security → Reminders", fix: .systemSettings(remindersPrivacy))],
                evidence: "Reminders access: denied"))
        }
        if i.calendar == .denied {
            r.issues.append(HealthIssue(id: "permission.calendar", kind: .needsYou, symbol: "calendar", title: "Calendar is closed to Counterphase",
                why: "The Brief and Agenda cannot show your events until access is allowed.",
                actions: [HealthAction("Open System Settings", help: "Privacy & Security → Calendars", fix: .systemSettings(calendarPrivacy))],
                evidence: "Calendar access: denied"))
        }

        // Agents whose last check failed.
        for a in i.agents where a.ok == false && !i.offline {
            r.issues.append(HealthIssue(id: "agent:" + a.id, kind: .needsYou, symbol: "person.crop.circle.badge.exclamationmark",
                title: "\(a.name) is not answering", why: "Its last check failed, so requests to it wait. It may be offline or its key may have changed.",
                actions: [HealthAction("Agent settings", help: "Open Settings → Agents to test it again", fix: .settings(.agents))],
                evidence: a.checked.map { "Last checked \(time.string(from: $0))" } ?? ""))
        }

        r.issues = r.issues.filter { $0.kind == .needsYou } + r.issues.filter { $0.kind == .degraded }
        r.connections = connections(i, report: r, time: time)
        return r
    }

    /// The on-device assistant's card. A download put off or paused is your choice: a quiet card saying what waits,
    /// with the download one click away. A download that failed, with its reason, needs you.
    static func onDeviceIssue(_ wait: OnDeviceWait) -> HealthIssue {
        let models = HealthAction("Models", help: "Open Settings → AI & Usage", fix: .settings(.models))
        let size = BuiltInModel.sizeText
        switch wait {
        case .notDownloaded:
            return HealthIssue(id: "assistant.ondevice", kind: .degraded, symbol: "arrow.down.circle", title: "Summaries are waiting",
                why: "The built-in model is not on this Mac yet. Mail still sorts; summaries and drafts start once it is downloaded.",
                actions: [HealthAction("Download", help: "Download the built-in model (\(size)). It stays on this Mac.", fix: .downloadAssistant), models],
                evidence: "On-device assistant chosen; built-in model not downloaded")
        case .paused:
            return HealthIssue(id: "assistant.ondevice", kind: .degraded, symbol: "pause.circle", title: "Model download paused",
                why: "Mail still sorts; summaries and drafts start once the built-in model has finished downloading.",
                actions: [HealthAction("Resume", help: "Carry on downloading the built-in model where it stopped", fix: .downloadAssistant), models],
                evidence: "On-device assistant chosen; built-in model part downloaded")
        case .failed(let why):
            return HealthIssue(id: "assistant.ondevice", kind: .needsYou, symbol: "arrow.down.circle", title: "The built-in model did not download",
                why: why + " Summaries and drafts wait for it.",
                actions: [HealthAction("Try again", help: "Download the built-in model again; it picks up where it stopped", fix: .downloadAssistant), models],
                evidence: why)
        case .appleOff:
            return HealthIssue(id: "assistant.ondevice", kind: .degraded, symbol: "sparkles", title: "Apple Intelligence is off",
                why: "Summaries and drafts use Apple's model on this Mac, and wait until it is turned on.",
                actions: [HealthAction("Open System Settings", help: "Apple Intelligence & Siri", fix: .systemSettings(AppleModelStatus.settingsURL)), models],
                evidence: "On-device assistant chosen; Apple Intelligence not enabled")
        }
    }

    static func connections(_ i: HealthInputs, report: HealthReport, time: DateFormatter) -> [HealthConnection] {
        var rows: [HealthConnection] = []
        let causes = Set(report.issues.map(\.id))
        if !i.mail.isEmpty {
            let bad = i.mail.filter { a in causes.contains { $0.hasSuffix(":" + a.id) && $0.hasPrefix("mail.") } }
            let last = i.mail.compactMap(\.lastSynced).max()
            let detail = "\(i.mail.count) \(i.mail.count == 1 ? "account" : "accounts")" + (last.map { " · \(time.string(from: $0))" } ?? "")
            rows.append(HealthConnection(id: "mail", name: "Mail", detail: detail, state: bad.isEmpty ? (i.offline ? .waiting : .ok) : .attention,
                                         pane: .accounts, help: "Mail accounts. Last checked " + (last.map { time.string(from: $0) } ?? "not yet")))
        }
        if i.feeds > 0 {
            rows.append(HealthConnection(id: "feeds", name: "Feeds", detail: "\(i.feeds) \(i.feeds == 1 ? "feed" : "feeds")",
                                         state: i.offline ? .waiting : .ok, pane: .social, help: "Feeds are checked on their own schedule"))
        }
        if let a = i.assistant {
            let attention = report.issues.contains { $0.id.hasPrefix("assistant.") && $0.kind == .needsYou }
            // A model put off or paused waits, like the sorting model that is not downloaded.
            let waiting = i.onDevice != nil && !attention
            rows.append(HealthConnection(id: "assistant", name: "Assistant", detail: i.onDevice == nil ? a : "Waiting for the on-device model",
                                         state: attention ? .attention : waiting ? .waiting : .ok, pane: .models,
                                         help: "Writes summaries and drafts"))
        }
        if let chip = i.sorter {
            let notDownloaded = { if case .needsDownload = chip.state { true } else { false } }()
            rows.append(HealthConnection(id: "sorter", name: "Sorting",
                                         detail: notDownloaded ? "Rules for now; the sorting model is not downloaded" : chip.classifier,
                                         state: causes.contains("sorter") ? .attention : (notDownloaded ? .waiting : .ok),
                                         pane: .models, help: "Sorts your mail on this Mac"))
        }
        if let rem = i.reminders, rem != .notDetermined {
            rows.append(HealthConnection(id: "reminders", name: "Reminders", detail: rem == .granted ? "Allowed" : "Not allowed",
                                         state: rem == .granted ? .ok : .attention, pane: .upcoming, help: "Apple Reminders, read on this Mac"))
        }
        if let cal = i.calendar, cal != .notDetermined {
            rows.append(HealthConnection(id: "calendar", name: "Calendar", detail: cal == .granted ? "Allowed" : "Not allowed",
                                         state: cal == .granted ? .ok : .attention, pane: .upcoming, help: "Apple Calendar, read on this Mac"))
        }
        if !i.agents.isEmpty {
            let bad = i.agents.contains { $0.ok == false }
            rows.append(HealthConnection(id: "agents", name: "Agents", detail: i.agents.map(\.name).joined(separator: " · "),
                                         state: bad ? .attention : .ok, pane: .agents, help: "Personal agents Counterphase can send to"))
        }
        return rows
    }
}
