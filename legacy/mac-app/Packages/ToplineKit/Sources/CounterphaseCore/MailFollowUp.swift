// Track (W): follow-up tracking for mail (docs/proposals/2026-12-09-mail-follow-up-tracking-fable.md). Pure parts:
// the tracker itself, telling an automatic reply from a real one, guessing the mode, working-day arithmetic, the
// watcher that closes a tracker on a real reply, which trackers the Brief shows and the fixed chase sentence.
// No model call and no network: everything here is decided from headers and the stored snippet.

import Foundation

// MARK: - The tracker

/// What a tracker is waiting for.
public enum MailFollowUpMode: String, Codable, Sendable, CaseIterable, Hashable {
    /// Their move: it comes back on the check-in day only if nobody replied.
    case waitingForReply = "waiting"
    /// My move: one Apple Reminder with an alert, linked back to the mail.
    case action

    /// The chooser's line: "Waiting on a reply" / "Something to do".
    public var title: String {
        switch self {
        case .waitingForReply: "Waiting on a reply"
        case .action: "Something to do"
        }
    }

    public var flipped: MailFollowUpMode { self == .waitingForReply ? .action : .waitingForReply }
}

/// Where a tracker is in its life. Only `waiting` trackers are watched or surfaced.
public enum MailFollowUpStatus: String, Codable, Sendable, CaseIterable, Hashable {
    /// Open: watched until the check-in.
    case waiting
    /// A real reply came; closed without a word.
    case resolved
    /// Stopped by the owner (Done, or the reminder ticked off).
    case done
    /// Went quiet: three check-ins or 30 days with nothing; it never raises a card again.
    case expired
}

/// One tracked mail. Survives archiving and the body leaving the index: it holds copies of what the card shows and
/// no foreign key to the message.
public struct MailFollowUp: Codable, Sendable, Hashable, Identifiable {
    public var id: Int64
    public var account: String
    /// The Message-ID it was set on (or of the mail just sent), lower case, no brackets.
    public var msgID: String
    /// The conversation root (`message.root`, `ConversationRoot.compute`). Empty when unknown.
    public var threadRoot: String
    /// The local message row, when known, so Open mail is one click. Nil for a mail sent from the composer.
    public var mailID: Int64?
    public var subject: String
    /// Who it waits on, as shown: "Acme Repairs".
    public var counterparty: String
    /// Their address, lower case; the thread-less reply match.
    public var counterpartyAddr: String
    public var mode: MailFollowUpMode
    /// The next check-in (waiting) or the reminder's due time (action).
    public var dueAt: Timestamp
    public var createdAt: Timestamp
    /// What "2 days" counts from: my newest message in the conversation, else when it was set.
    public var sinceAt: Timestamp
    public var status: MailFollowUpStatus
    /// The EventKit reminder (or task app reference) for an action tracker.
    public var reminderID: String?
    /// How many times "Still waiting" moved it on.
    public var snoozeCount: Int
    /// A quiet note (the reminder's title for an action tracker).
    public var note: String
    /// The reply that closed it, and when.
    public var resolvedMid: String?
    public var resolvedAt: Timestamp?

    public init(id: Int64 = 0, account: String = "", msgID: String, threadRoot: String = "", mailID: Int64? = nil, subject: String = "",
                counterparty: String = "", counterpartyAddr: String = "", mode: MailFollowUpMode = .waitingForReply, dueAt: Timestamp,
                createdAt: Timestamp, sinceAt: Timestamp? = nil, status: MailFollowUpStatus = .waiting, reminderID: String? = nil,
                snoozeCount: Int = 0, note: String = "", resolvedMid: String? = nil, resolvedAt: Timestamp? = nil) {
        self.id = id; self.account = account; self.msgID = msgID; self.threadRoot = threadRoot; self.mailID = mailID
        self.subject = subject; self.counterparty = counterparty; self.counterpartyAddr = counterpartyAddr.lowercased()
        self.mode = mode; self.dueAt = dueAt; self.createdAt = createdAt; self.sinceAt = sinceAt ?? createdAt; self.status = status
        self.reminderID = reminderID; self.snoozeCount = snoozeCount; self.note = note
        self.resolvedMid = resolvedMid; self.resolvedAt = resolvedAt
    }

    public var isOpen: Bool { status == .waiting }

    /// Open and its check-in has arrived.
    public func isDue(now: Timestamp) -> Bool { isOpen && dueAt <= now }

    /// "Acme Repairs", else the address, else "them".
    public var who: String {
        let name = counterparty.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty { return name }
        return counterpartyAddr.isEmpty ? "them" : counterpartyAddr
    }

    /// The title a card and an Agenda row read: "No reply from Acme Repairs · 2 days".
    public func noReplyLine(now: Timestamp) -> String {
        "No reply from \(who) · " + FollowUpText.age(from: sinceAt, to: now)
    }
}

// MARK: - Telling an automatic reply from a real one

/// The header and text facts a reply is judged on. All stored on `message` today, plus `auto_flags`.
public struct ReplyFacts: Sendable, Hashable {
    public var fromAddr: String
    public var fromName: String
    public var subject: String
    /// The stored snippet (about 300 characters).
    public var snippet: String
    /// `Auto-Submitted`, lower case ("auto-replied", "auto-generated", "no").
    public var autoSubmitted: String
    /// `Precedence`, lower case ("bulk", "list", "junk", "auto_reply").
    public var precedence: String
    /// `X-Auto-Response-Suppress` was present.
    public var autoResponseSuppress: Bool
    /// `Return-Path: <>` (RFC 3834's mark of an automatic message).
    public var nullReturnPath: Bool
    /// `multipart/report` (a bounce or delivery report).
    public var report: Bool
    public var listID: String
    public var listUnsub: Bool

    public init(fromAddr: String = "", fromName: String = "", subject: String = "", snippet: String = "", autoSubmitted: String = "",
                precedence: String = "", autoResponseSuppress: Bool = false, nullReturnPath: Bool = false, report: Bool = false,
                listID: String = "", listUnsub: Bool = false) {
        self.fromAddr = fromAddr.lowercased(); self.fromName = fromName; self.subject = subject; self.snippet = snippet
        self.autoSubmitted = autoSubmitted.lowercased(); self.precedence = precedence.lowercased()
        self.autoResponseSuppress = autoResponseSuppress; self.nullReturnPath = nullReturnPath; self.report = report
        self.listID = listID; self.listUnsub = listUnsub
    }

    /// From the stored `auto_flags` bit field (`AutoReplyFlags`).
    public init(fromAddr: String, fromName: String = "", subject: String, snippet: String, autoSubmitted: String, precedence: String,
                autoFlags: Int, listID: String = "", listUnsub: Bool = false) {
        self.init(fromAddr: fromAddr, fromName: fromName, subject: subject, snippet: snippet, autoSubmitted: autoSubmitted,
                  precedence: precedence, autoResponseSuppress: autoFlags & AutoReplyFlags.responseSuppress != 0,
                  nullReturnPath: autoFlags & AutoReplyFlags.nullReturnPath != 0, report: autoFlags & AutoReplyFlags.report != 0,
                  listID: listID, listUnsub: listUnsub)
    }
}

/// The three header facts kept at ingest as one small bit field (`message.auto_flags`).
public enum AutoReplyFlags {
    public static let responseSuppress = 1
    public static let nullReturnPath = 2
    public static let report = 4

    /// The bits from raw header values. `returnPathRaw` is the header as written ("<>" for a null path).
    public static func flags(autoResponseSuppress: String?, returnPathRaw: String?, contentType: String?) -> Int {
        var f = 0
        if let s = autoResponseSuppress, !s.trimmingCharacters(in: .whitespaces).isEmpty { f |= responseSuppress }
        if let rp = returnPathRaw?.trimmingCharacters(in: .whitespacesAndNewlines), rp == "<>" || rp == "< >" { f |= nullReturnPath }
        if let ct = contentType?.lowercased(), ct.contains("multipart/report") { f |= report }
        return f
    }
}

/// Deterministic, on-device: is this reply an automatic one (an acknowledgement, an out-of-office, a bounce)?
/// The rule is "close only on confident human": anything automatic never closes a Waiting tracker.
public enum AutoReplyDetector {
    /// Sender local parts that never belong to a person replying.
    static let robotLocalParts = ["noreply", "no-reply", "no_reply", "donotreply", "do-not-reply", "do_not_reply", "mailer-daemon",
                                  "postmaster", "autoreply", "auto-reply", "auto-confirm", "autoresponder", "bounce", "bounces"]

    /// Subjects of automatic replies, in English, French, German, Spanish and Italian. Lower case.
    static let subjectPhrases = [
        "automatic reply", "automated reply", "automated response", "automatic response", "auto-reply", "autoreply", "auto reply",
        "auto response", "auto-response", "out of office", "out of the office", "ooo:", "we have received your", "we've received your",
        "thank you for contacting", "thanks for contacting", "thank you for your enquiry", "thank you for your inquiry",
        "ticket received", "request received", "enquiry received", "inquiry received", "has been received", "ticket created",
        "case created", "undeliverable", "delivery status notification", "mail delivery failed", "returned mail",
        "réponse automatique", "absence du bureau", "absent du bureau", "accusé de réception",
        "automatische antwort", "abwesenheitsnotiz", "abwesend", "eingangsbestätigung",
        "respuesta automática", "respuesta automatica", "fuera de la oficina", "acuse de recibo",
        "risposta automatica", "fuori ufficio", "fuori sede",
    ]

    /// Openings of automatic replies, read in the stored snippet. Lower case.
    static let openingPhrases = [
        "this is an automated", "this is an automatic", "this is an auto-generated", "this message was sent automatically",
        "this is a no-reply", "do not reply to this", "please do not reply", "has been received", "have received your",
        "will be reviewed during office hours", "during office hours", "we aim to respond within", "we aim to reply within",
        "we will respond within", "we will get back to you within", "we'll get back to you within",
        "currently out of the office", "i am out of the office", "i'm out of the office",
        "i am currently away", "i'm currently away", "i am on annual leave", "i'm on annual leave", "with limited access to email",
        "thank you for contacting", "thanks for contacting", "thank you for your enquiry", "thank you for your inquiry",
        "your ticket number", "your reference number", "your case number",
        "je suis absent", "je suis actuellement absent", "ceci est une réponse automatique", "nous avons bien reçu",
        "ich bin derzeit nicht im büro", "ich bin nicht im büro", "dies ist eine automatische", "wir haben ihre",
        "estoy fuera de la oficina", "esta es una respuesta automática", "hemos recibido su",
        "sono fuori ufficio", "questa è una risposta automatica", "abbiamo ricevuto la sua",
    ]

    /// Why a reply is automatic, in order of evidence. Empty: it reads like a person.
    public static func reasons(_ r: ReplyFacts) -> [String] {
        var out: [String] = []
        // 1. Headers.
        if !["", "no"].contains(r.autoSubmitted) { out.append("auto-submitted") }
        if ["bulk", "list", "junk", "auto_reply", "auto-reply"].contains(r.precedence) { out.append("precedence") }
        if r.autoResponseSuppress { out.append("x-auto-response-suppress") }
        if r.nullReturnPath { out.append("null-return-path") }
        if r.report { out.append("delivery-report") }
        if !r.listID.isEmpty || r.listUnsub { out.append("mailing-list") }
        // 2. Sender.
        let local = r.fromAddr.split(separator: "@").first.map(String.init) ?? ""
        if robotLocalParts.contains(where: { local == $0 || local.hasPrefix($0 + "+") || local.hasPrefix($0 + ".") })
            || Categoriser.isNoreply(r.fromAddr) {
            out.append("no-reply-sender")
        }
        // 3. Subject.
        let subject = r.subject.lowercased()
        if subjectPhrases.contains(where: { subject.contains($0) }) { out.append("subject") }
        // 4. Opening text.
        let opening = String(r.snippet.lowercased().prefix(300))
        if openingPhrases.contains(where: { opening.contains($0) }) { out.append("opening") }
        return out
    }

    /// Any evidence at all: automatic. A tracker is closed only by a reply with none.
    public static func isAutomated(_ r: ReplyFacts) -> Bool { !reasons(r).isEmpty }
}

// MARK: - Guessing the mode

/// What the guess reads, all already on `MailItem` or in the store.
public struct FollowUpGuessInput: Sendable, Hashable {
    /// The mail is mine (sent).
    public var mine: Bool
    /// My message is the newest human one in the conversation.
    public var lastIsMine: Bool
    /// The mail is an automatic acknowledgement.
    public var automated: Bool
    /// I have replied and nothing came after.
    public var replied: Bool
    /// The classifier says it needs an action.
    public var needsAction: Bool
    /// Subject, summary action and snippet, for "please…", "by Friday".
    public var text: String
    /// I ever wrote in this conversation.
    public var everWrote: Bool

    public init(mine: Bool = false, lastIsMine: Bool = false, automated: Bool = false, replied: Bool = false, needsAction: Bool = false,
                text: String = "", everWrote: Bool = false) {
        self.mine = mine; self.lastIsMine = lastIsMine; self.automated = automated; self.replied = replied
        self.needsAction = needsAction; self.text = text; self.everWrote = everWrote
    }
}

public enum FollowUpModeGuess {
    /// Phrases that ask me to do something.
    static let askPhrases = ["please ", "could you", "can you", "would you", "kindly", "let me know", "let us know", "action required",
                             "action needed", "reminder:", "don't forget", "do not forget", "remember to", "make sure", "you need to",
                             "you must", "required to", "sign ", "return the", "send us", "send me", "fill in", "complete the",
                             "confirm ", "rsvp", "deadline", "due ", "pay ", "renew"]

    /// Waiting for Sent mail, my last word, an automatic acknowledgement or a reply of mine; Something to do when it
    /// asks me for something or names a day; else Waiting only if I ever wrote in the conversation.
    public static func guess(_ i: FollowUpGuessInput, now: Date = Date(), calendar: Calendar = .current) -> MailFollowUpMode {
        if i.mine || i.lastIsMine || i.automated { return .waitingForReply }
        if i.replied { return .waitingForReply }
        if i.needsAction || asksSomething(i.text) || FollowUpDates.deadline(in: i.text, now: now, calendar: calendar) != nil { return .action }
        return i.everWrote ? .waitingForReply : .action
    }

    public static func asksSomething(_ text: String) -> Bool {
        let t = " " + text.lowercased() + " "
        return askPhrases.contains { t.contains($0) }
    }
}

// MARK: - Working days and check-in times

/// Monday to Friday, ignoring public holidays (open question 4, recommended default).
public enum WorkingDays {
    /// Check-ins land at this hour on a working day, like Later's "tomorrow 08:00".
    public static let checkInHour = 8
    /// A reminder for something to do: 09:00.
    public static let actionHour = 9

    public static func isWorkingDay(_ date: Date, calendar: Calendar) -> Bool {
        let wd = calendar.component(.weekday, from: date)          // 1 Sunday … 7 Saturday
        return wd != 1 && wd != 7
    }

    /// `n` working days after `date`'s day, at `hour`. Saturday + 2 is Tuesday; Wednesday + 2 is Friday.
    public static func add(_ n: Int, to date: Date, calendar: Calendar, hour: Int = checkInHour) -> Date {
        var day = calendar.startOfDay(for: date)
        var left = max(0, n)
        while left > 0 {
            day = calendar.date(byAdding: .day, value: 1, to: day) ?? day
            if isWorkingDay(day, calendar: calendar) { left -= 1 }
        }
        return at(hour, on: day, calendar: calendar)
    }

    /// The next working day's morning (tomorrow, or Monday from Friday or the weekend).
    public static func tomorrowMorning(from date: Date, calendar: Calendar, hour: Int = checkInHour) -> Date {
        add(1, to: date, calendar: calendar, hour: hour)
    }

    /// Monday of next week, at `hour`.
    public static func nextWeek(from date: Date, calendar: Calendar, hour: Int = checkInHour) -> Date {
        var day = calendar.startOfDay(for: date)
        repeat { day = calendar.date(byAdding: .day, value: 1, to: day) ?? day } while calendar.component(.weekday, from: day) != 2
        return at(hour, on: day, calendar: calendar)
    }

    /// `date`'s day at `hour`, moved to the next working day when it falls on a weekend.
    public static func onWorkingDay(_ date: Date, calendar: Calendar, hour: Int) -> Date {
        var day = calendar.startOfDay(for: date)
        while !isWorkingDay(day, calendar: calendar) { day = calendar.date(byAdding: .day, value: 1, to: day) ?? day }
        return at(hour, on: day, calendar: calendar)
    }

    static func at(_ hour: Int, on day: Date, calendar: Calendar) -> Date {
        calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day
    }
}

/// A date the mail itself names: "tomorrow", "by Friday", "on Monday", "today", "next week".
public enum FollowUpDates {
    static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]

    /// The first deadline the text names, as that day at the action hour, never in the past. Nil: none named.
    public static func deadline(in text: String, now: Date, calendar: Calendar) -> Date? {
        let t = " " + text.lowercased().replacingOccurrences(of: "\n", with: " ") + " "
        let today = calendar.startOfDay(for: now)
        func day(_ d: Date) -> Date { WorkingDays.at(WorkingDays.actionHour, on: d, calendar: calendar) }
        if t.contains(" tomorrow") { return day(calendar.date(byAdding: .day, value: 1, to: today) ?? today) }
        if t.contains("end of the week") || t.contains("end of week") || t.contains("this week") {
            return weekday(6, after: today, calendar: calendar, includeToday: true).map(day)
        }
        if t.contains("next week") { return WorkingDays.nextWeek(from: now, calendar: calendar, hour: WorkingDays.actionHour) }
        for (i, name) in weekdays.enumerated() {
            for lead in [" by ", " on ", " before ", " until ", " this ", " next "] where t.contains(lead + name) {
                return weekday(i + 1, after: today, calendar: calendar, includeToday: false).map(day)
            }
        }
        if t.contains(" today") || t.contains(" tonight") || t.contains("end of the day") || t.contains(" eod ") {
            let d = day(today)
            return d > now ? d : nil
        }
        return nil
    }

    /// The next `weekday` (1 Sunday … 7 Saturday) from `day`.
    static func weekday(_ weekday: Int, after day: Date, calendar: Calendar, includeToday: Bool) -> Date? {
        var d = day
        if !includeToday { d = calendar.date(byAdding: .day, value: 1, to: d) ?? d }
        for _ in 0..<8 {
            if calendar.component(.weekday, from: d) == weekday { return d }
            d = calendar.date(byAdding: .day, value: 1, to: d) ?? d
        }
        return nil
    }
}

/// One of the chooser's times.
public struct FollowUpChoice: Sendable, Hashable, Identifiable {
    /// 1–4: the key that picks it.
    public var number: Int
    public var title: String
    public var date: Date
    public var id: Int { number }

    public init(number: Int, title: String, date: Date) { self.number = number; self.title = title; self.date = date }
}

public enum FollowUpTiming {
    /// The chooser's four times for a mode. The first is the smart default `↩` takes.
    /// Waiting: 2 working days, 3 working days, Next week, Tomorrow morning.
    /// Something to do: the day the mail names (else tomorrow morning), tomorrow morning, 2 working days, Next week.
    public static func choices(for mode: MailFollowUpMode, now: Date, calendar: Calendar, deadline: Date? = nil) -> [FollowUpChoice] {
        switch mode {
        case .waitingForReply:
            return [
                FollowUpChoice(number: 1, title: "2 working days", date: WorkingDays.add(2, to: now, calendar: calendar)),
                FollowUpChoice(number: 2, title: "3 working days", date: WorkingDays.add(3, to: now, calendar: calendar)),
                FollowUpChoice(number: 3, title: "Next week", date: WorkingDays.nextWeek(from: now, calendar: calendar)),
                FollowUpChoice(number: 4, title: "Tomorrow morning", date: WorkingDays.tomorrowMorning(from: now, calendar: calendar)),
            ]
        case .action:
            let morning = WorkingDays.tomorrowMorning(from: now, calendar: calendar, hour: WorkingDays.actionHour)
            let first = deadline.map { FollowUpChoice(number: 1, title: "On the day", date: $0) }
                ?? FollowUpChoice(number: 1, title: "Tomorrow morning", date: morning)
            var out = [first]
            if deadline != nil { out.append(FollowUpChoice(number: 2, title: "Tomorrow morning", date: morning)) }
            out.append(FollowUpChoice(number: out.count + 1, title: "2 working days",
                                      date: WorkingDays.add(2, to: now, calendar: calendar, hour: WorkingDays.actionHour)))
            out.append(FollowUpChoice(number: out.count + 1, title: "Next week",
                                      date: WorkingDays.nextWeek(from: now, calendar: calendar, hour: WorkingDays.actionHour)))
            return Array(out.prefix(4))
        }
    }

    /// "Still waiting": three more working days from now.
    public static func stillWaiting(now: Date, calendar: Calendar) -> Date { WorkingDays.add(3, to: now, calendar: calendar) }

    /// The composer's switch: "If no reply, track (+2d)".
    public static func composerDefault(now: Date, calendar: Calendar) -> Date { WorkingDays.add(2, to: now, calendar: calendar) }
}

// MARK: - The watcher

/// One message in the store, as the watcher reads it.
public struct FollowUpMessage: Sendable, Hashable {
    public var mid: String
    public var account: String
    public var root: String
    public var ts: Timestamp
    /// Sent by me (a Sent copy, or one of my addresses).
    public var mine: Bool
    public var facts: ReplyFacts

    public init(mid: String, account: String, root: String, ts: Timestamp, mine: Bool, facts: ReplyFacts) {
        self.mid = mid; self.account = account; self.root = root; self.ts = ts; self.mine = mine; self.facts = facts
    }
}

public enum FollowUpChange: Sendable, Hashable {
    /// A real reply came: closed, tagged "The reply you were waiting for".
    case resolve(id: Int64, by: String, at: Timestamp)
    /// I wrote again in the conversation: the count restarts from my new message.
    case reanchor(id: Int64, since: Timestamp)
    /// Three check-ins or 30 days with nothing: it goes quiet.
    case expire(id: Int64)
}

public enum FollowUpWatcher {
    /// After this long with no activity, a tracker goes quiet (the same as `Freshness.todoWindow`).
    public static let quietAfter: Timestamp = 30 * 86_400
    /// After this many "Still waiting", a passed check-in makes it go quiet instead of raising another card.
    public static let maxChecks = 3

    /// Open Waiting trackers and the store's messages in, changes out. A message counts when it is on the same
    /// account, newer than the tracker's `sinceAt`, not the anchor itself, and either in the same conversation or a
    /// thread-less mail from the address it waits on. Mine re-anchors; a person's reply closes; anything automatic is
    /// ignored.
    public static func evaluate(_ trackers: [MailFollowUp], messages: [FollowUpMessage], now: Timestamp) -> [FollowUpChange] {
        var out: [FollowUpChange] = []
        for t in trackers where t.isOpen && t.mode == .waitingForReply {
            let related = messages.filter { m in
                m.account == t.account && m.ts > t.sinceAt && m.mid != t.msgID && matches(m, t)
            }.sorted { $0.ts < $1.ts }
            var since = t.sinceAt
            var closed = false
            for m in related {
                if m.mine {
                    since = max(since, m.ts)
                    continue
                }
                guard m.ts > since, !AutoReplyDetector.isAutomated(m.facts) else { continue }
                out.append(.resolve(id: t.id, by: m.mid, at: m.ts))
                closed = true
                break
            }
            if closed { continue }
            if since > t.sinceAt {
                out.append(.reanchor(id: t.id, since: since))
                continue
            }
            if now - t.sinceAt > quietAfter || (t.snoozeCount >= maxChecks && t.dueAt <= now) { out.append(.expire(id: t.id)) }
        }
        return out
    }

    /// Same conversation root, or a mail with no thread headers (its own root) from the address it waits on.
    static func matches(_ m: FollowUpMessage, _ t: MailFollowUp) -> Bool {
        if !t.threadRoot.isEmpty, m.root == t.threadRoot { return true }
        let threadless = m.root.isEmpty || m.root == m.mid
        return threadless && !t.counterpartyAddr.isEmpty && m.facts.fromAddr == t.counterpartyAddr
    }
}

// MARK: - The Brief, Agenda and Mail surfacing

public enum FollowUpSurface {
    /// A due card stays on the Brief this long, then folds into "Still to do" (open question 3).
    public static let cardLifetime: Timestamp = 3 * 86_400

    /// Due Waiting trackers whose check-in passed less than three days ago, oldest check-in first.
    public static func briefCards(_ trackers: [MailFollowUp], now: Timestamp) -> [MailFollowUp] {
        trackers.filter { $0.mode == .waitingForReply && $0.isDue(now: now) && now - $0.dueAt < cardLifetime }
            .sorted { ($0.dueAt, $0.id) < ($1.dueAt, $1.id) }
    }

    /// Due Waiting trackers older than the card's lifetime: counted in "Still to do", no card.
    public static func folded(_ trackers: [MailFollowUp], now: Timestamp) -> [MailFollowUp] {
        trackers.filter { $0.mode == .waitingForReply && $0.isDue(now: now) && now - $0.dueAt >= cardLifetime }
    }

    /// Mail's folded "Waiting · N" list: open trackers, due ones first, then newest first.
    public static func waitingList(_ trackers: [MailFollowUp], now: Timestamp) -> [MailFollowUp] {
        trackers.filter(\.isOpen).sorted { a, b in
            let da = a.isDue(now: now), db = b.isDue(now: now)
            if da != db { return da }
            return a.createdAt != b.createdAt ? a.createdAt > b.createdAt : a.id > b.id
        }
    }

    /// "Waiting · 3", "Waiting · 3 · 1 due".
    public static func waitingLabel(_ trackers: [MailFollowUp], now: Timestamp) -> String {
        let open = trackers.filter(\.isOpen)
        let due = open.filter { $0.isDue(now: now) }.count
        return "Waiting · \(open.count)" + (due > 0 ? " · \(due) due" : "")
    }
}

// MARK: - Words

public enum FollowUpText {
    /// Why line on the reply that closed a tracker.
    public static let replyNote = "The reply you were waiting for"
    public static let pillTitle = "Track"
    public static let pillHelp = "Keep track of this: it comes back only if nobody replies"
    public static let composerChip = "If no reply, track (+2d)"

    /// "today", "1 day", "2 days", "3 weeks".
    public static func age(from: Timestamp, to: Timestamp) -> String {
        let days = max(0, (to - from) / 86_400)
        if days == 0 { return "today" }
        if days < 14 { return days == 1 ? "1 day" : "\(days) days" }
        let weeks = days / 7
        return "\(weeks) weeks"
    }

    /// "Fri 11 Dec".
    public static func day(_ ts: Timestamp, calendar: Calendar) -> String {
        formatter("EEE d MMM", calendar).string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }

    /// "Monday 7 December".
    public static func longDay(_ ts: Timestamp, calendar: Calendar) -> String {
        formatter("EEEE d MMMM", calendar).string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }

    /// The toast after Track: "Waiting on Acme Repairs · check Fri 11 Dec", "Reminder set · Thu 10 Dec, 09:00".
    public static func trackedLine(_ f: MailFollowUp, calendar: Calendar) -> String {
        switch f.mode {
        case .waitingForReply: "Waiting on \(f.who) · check \(day(f.dueAt, calendar: calendar))"
        case .action: "Reminder set · \(day(f.dueAt, calendar: calendar)), \(formatter("HH:mm", calendar).string(from: Date(timeIntervalSince1970: TimeInterval(f.dueAt))))"
        }
    }

    /// The reminder's notes: the mail's Message-ID as a `message://` link (Apple Mail opens it on the Mac and the
    /// iPhone) and nothing else from the mail.
    public static func reminderNotes(mid: String) -> String {
        let clean = mid.trimmingCharacters(in: CharacterSet(charactersIn: "<> \t\r\n"))
        guard !clean.isEmpty else { return "" }
        let encoded = ("<" + clean + ">").addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? clean
        return "From Counterphase: message://" + encoded
    }

    /// Slice 1's chase: a fixed polite sentence with the real date. Never sent for you; it is the composer's text.
    public static func chase(_ f: MailFollowUp, calendar: Calendar) -> String {
        let when = longDay(f.sinceAt, calendar: calendar)
        let ask = f.snoozeCount > 0 ? "Could you let me know where this stands, please?" : "Could you let me know where this stands?"
        return "I'm following up on my message of \(when), below. \(ask)"
    }

    static func formatter(_ format: String, _ calendar: Calendar) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = format
        return f
    }
}
