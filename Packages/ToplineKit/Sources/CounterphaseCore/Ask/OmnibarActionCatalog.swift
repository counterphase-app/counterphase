// The Omnibar's typed action catalog (slice 2, 9 December 2026; docs/proposals/2026-12-09-omnibar-actions-and-whimsy-fable.md
// §2–3). A brain-dump typed or dictated into the bar ("archive today's newsletters, track the plumber email, write to
// Priya about the invoice, dentist Thursday at 3") is read by one model call into proposals of five kinds. The model
// sees the reader's words, today's date and the names of their calendars and lists; it never sees mail. Mail it refers
// to comes back as match criteria (sender words, a category, a received window), which the app resolves on this Mac.
//
// Pure: no model, no store, no UI. Every field is checked here before anything is shown; nothing here acts.
//
// Safety, by construction:
//   - the catalog has no delete, no send, no move and no mark: a model cannot propose them, and asking for them is
//     refused with a plain line;
//   - a mail proposal is words only, never an id; a filter with no narrowing criterion, an unknown category or window,
//     or a date further back than `maxLookbackDays` is refused whole (a bad field never widens the match);
//   - a batch is capped at `mailCap` (100) mails when it is resolved;
//   - a draft's `to` is words only: an address from the model is dropped, so To is filled on this Mac or left empty.
//
// The same entries are the future MCP tool list: each has a name, a one-line description and an input schema, and
// `validate(tool:arguments:)` takes a tool call in that shape.

import Foundation

// MARK: - The catalog

/// The five things a dump may propose.
public enum OmnibarTool: String, CaseIterable, Sendable, Hashable {
    case archiveMail = "propose_archive_mail"
    case trackMail = "propose_track_mail"
    case saveReadingList = "propose_save_reading_list"
    case emailDraft = "propose_email_draft"
    case agendaItems = "propose_agenda_items"

    /// The key in the one-call answer (`OmnibarActionPrompt.schemaJSON`). Agenda items use `events` and `reminders`,
    /// exactly as `AgendaExtraction.parse` reads them.
    public var wireKey: String {
        switch self {
        case .archiveMail: "archive"
        case .trackMail: "track_mail"
        case .saveReadingList: "save_reading_list"
        case .emailDraft: "email_drafts"
        case .agendaItems: "events"
        }
    }

    /// A triage verb (the three that resolve a filter against Mail and/or Feeds).
    public var isMail: Bool { self == .archiveMail || self == .trackMail || self == .saveReadingList }

    public static func named(_ name: String) -> OmnibarTool? {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if n == "archive_mail" || n == "archive_feed" || n == "propose_archive" || n == "propose_archive_feed" {
            return .archiveMail
        }
        return allCases.first { $0.rawValue == n || $0.wireKey == n || $0.rawValue == "propose_" + n }
    }
}

/// What confirming a proposal changes.
public enum OmnibarActionEffect: String, Sendable, Hashable {
    /// Archive and Track and archive: the mailbox, through the guarded writer, with Undo.
    case changesMailbox
    /// Read later: the Reading list and Counterphase's own list; the mailbox is untouched.
    case localOnly
    /// Opens New message; the reader sends it, or not.
    case opensDraft
    /// Opens the review sheet; Add writes to Calendar or Reminders.
    case addsToAgenda
}

/// Where a proposal is confirmed.
public enum OmnibarActionSurface: String, Sendable, Hashable {
    case card, composer, reviewSheet
}

/// One field of a tool's input, for the schema and the prompt.
public struct OmnibarToolField: Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
        case string, integer, boolean
        case oneOf([String])
        case objects
    }
    public var name: String
    public var kind: Kind
    public var nullable: Bool
    public var meaning: String
}

/// One catalog entry: what an MCP tool definition needs, and what the prompt lists.
public struct OmnibarToolDefinition: Sendable, Hashable {
    public var tool: OmnibarTool
    public var summary: String
    public var fields: [OmnibarToolField]
    public var effect: OmnibarActionEffect
    public var undoable: Bool
    public var surface: OmnibarActionSurface

    public var name: String { tool.rawValue }

    /// The tool's input schema: every field required, nullable ones as `[type, "null"]`, nothing else allowed.
    public var inputSchemaJSON: String {
        if tool == .agendaItems {
            return #"{"type":"object","additionalProperties":false,"required":["events","reminders"],"properties":{"events":"#
                + OmnibarActionPrompt.eventsSchema(compact: false) + #","reminders":"# + OmnibarActionPrompt.remindersSchema + "}}"
        }
        return OmnibarActionPrompt.objectSchema(fields, described: true)
    }

    /// `{"name", "description", "inputSchema"}`: the MCP `tools/list` entry, for a later loopback server.
    public var mcpToolJSON: String {
        #"{"name":"# + OmnibarActionPrompt.quote(name) + #","description":"# + OmnibarActionPrompt.quote(summary)
            + #","inputSchema":"# + inputSchemaJSON + "}"
    }
}

public enum OmnibarActionCatalog {
    /// The most mails one confirmed batch may touch.
    public static let mailCap = 100
    /// The most mails `newest` alone (with no sender, category or day) may narrow to; "archive my last 100" is still too broad.
    public static let maxBareNewest = 10
    /// Proposals kept from one answer.
    public static let maxEvents = 20
    public static let maxReminders = 20
    public static let maxMailCommands = 3
    public static let maxDrafts = 2
    /// A date range may reach this far back; "a year ago" is refused.
    public static let maxLookbackDays = 31
    /// The reader's words sent to the model, at most.
    public static let wordsLimit = 2_000
    /// Clarify turns allowed per request: two on hosted models, one on the built-in on-device model.
    public static let maxClarifyTurnsHosted = 2
    public static let maxClarifyTurnsLocal = 1
    /// Length cap for each reader clarify answer sent back to the router.
    public static let clarifyAnswerLimit = 200
    static let wordLimit = 80
    static let subjectLimit = 200
    static let bodyLimit = 4_000

    /// The verbs that are not in the catalog and never will be.
    public static let forbiddenVerbs = ["delete", "trash", "erase", "send", "move", "mark", "spam", "junk", "unsubscribe",
                                        "forward", "reply", "remove", "empty", "purge"]

    static let filterFields: [OmnibarToolField] = [
        OmnibarToolField(name: "from", kind: .string, nullable: true,
                         meaning: "words from the sender's or source's name as the person said them, e.g. \"plumber\" or \"North News\""),
        OmnibarToolField(name: "domain", kind: .string, nullable: true, meaning: "a sender's or site's domain the person named, e.g. \"example.com\""),
        OmnibarToolField(name: "in", kind: .oneOf(OmnibarPlace.allCases.map(\.rawValue)), nullable: true,
                         meaning: "mail or feeds only when the person said where, else null"),
        OmnibarToolField(name: "media", kind: .oneOf(OmnibarFeedMedia.allCases.map(\.rawValue)), nullable: true,
                         meaning: "a kind of feed item when said: video, podcast, post or article"),
        OmnibarToolField(name: "category", kind: .oneOf(MailCategory.allCases.map(\.rawValue)), nullable: true,
                         meaning: "a kind of mail: newsletter, promotion, receipt, notification, delivery or other"),
        OmnibarToolField(name: "received", kind: .oneOf(OmnibarMailWindow.allCases.map(\.rawValue)), nullable: true,
                         meaning: "when it arrived or was published"),
        OmnibarToolField(name: "since", kind: .string, nullable: true, meaning: "arrived on or after this day, YYYY-MM-DD"),
        OmnibarToolField(name: "before", kind: .string, nullable: true, meaning: "arrived before this day, YYYY-MM-DD"),
        OmnibarToolField(name: "about", kind: .string, nullable: true, meaning: "words from the subject or title the person used"),
        OmnibarToolField(name: "unread_only", kind: .boolean, nullable: false, meaning: "only unread items"),
        OmnibarToolField(name: "held_only", kind: .boolean, nullable: false, meaning: "only mail Counterphase held back"),
        OmnibarToolField(name: "newest", kind: .integer, nullable: true,
                         meaning: "only the newest N matching items (1 for \"the last email\", 3 for \"my last three\"), or null for all"),
        OmnibarToolField(name: "this", kind: .boolean, nullable: false,
                         meaning: "true only when the person refers to the currently open item (\"this\", \"this one\", \"it\") and one is open"),
    ]

    /// The catalog, in the order the prompt lists it.
    public static let definitions: [OmnibarToolDefinition] = [
        OmnibarToolDefinition(
            tool: .agendaItems,
            summary: "Events and reminders the person asked to add. They are reviewed in a sheet before anything is added.",
            fields: [OmnibarToolField(name: "events", kind: .objects, nullable: false, meaning: "events with a day"),
                     OmnibarToolField(name: "reminders", kind: .objects, nullable: false, meaning: "to-dos, with a due day when said")],
            effect: .addsToAgenda, undoable: true, surface: .reviewSheet),
        OmnibarToolDefinition(
            tool: .archiveMail,
            summary: "Archive the mail or feed items the person described. Counterphase finds them and lists them for a click.",
            fields: filterFields, effect: .changesMailbox, undoable: true, surface: .card),
        OmnibarToolDefinition(
            tool: .trackMail,
            summary: "Track one email conversation the person described and archive it until the check-in day.",
            fields: filterFields + [
                OmnibarToolField(name: "check_in_days", kind: .integer, nullable: true, meaning: "days until the check-in, when said"),
                OmnibarToolField(name: "mode", kind: .oneOf(["waiting", "action"]), nullable: true,
                                 meaning: "waiting: waiting on their reply; action: something the person must do"),
            ],
            effect: .changesMailbox, undoable: true, surface: .card),
        OmnibarToolDefinition(
            tool: .saveReadingList,
            summary: "Save the mail or feed items the person described to their Reading list. The mailbox is not changed.",
            fields: filterFields, effect: .localOnly, undoable: true, surface: .card),
        OmnibarToolDefinition(
            tool: .emailDraft,
            summary: "A new email the person asked to write. It opens in New message only when they click; it is never sent.",
            fields: [
                OmnibarToolField(name: "to", kind: .string, nullable: false, meaning: "the recipient's name as the person said it, never an address"),
                OmnibarToolField(name: "subject", kind: .string, nullable: false, meaning: "a short subject"),
                OmnibarToolField(name: "body", kind: .string, nullable: false, meaning: "the message, short and plain, without a sign-off"),
            ],
            effect: .opensDraft, undoable: false, surface: .composer),
    ]

    public static func definition(_ tool: OmnibarTool) -> OmnibarToolDefinition {
        definitions.first { $0.tool == tool }!
    }

    /// `{"tools": [...]}`: the MCP `tools/list` answer.
    public static var mcpToolListJSON: String {
        #"{"tools":["# + definitions.map(\.mcpToolJSON).joined(separator: ",") + "]}"
    }
}

// MARK: - Places, media and mail/feed filters

/// Where a filter looks when the person named a place ("emails" → mail; "feeds" → feeds).
public enum OmnibarPlace: String, CaseIterable, Sendable, Hashable {
    case mail
    case feeds
}

/// A kind of feed item when the person named one ("videos", "episodes", "posts", "articles").
public enum OmnibarFeedMedia: String, CaseIterable, Sendable, Hashable {
    case video
    case podcast
    case post
    case article
}

/// One answered clarify question, sent back on the next router call so the call stays stateless.
public struct OmnibarClarifyTurn: Sendable, Hashable {
    public var question: String
    public var answer: String

    public init(question: String, answer: String) {
        self.question = question; self.answer = answer
    }
}

/// One bounded clarifying question and up to three quick-reply chips (schema v3).
public struct OmnibarClarify: Sendable, Hashable {
    public static let questionLimit = 120
    public static let optionLimit = 28
    public static let maxOptions = 3

    public var question: String
    public var options: [String]

    public init(question: String, options: [String] = []) {
        self.question = question; self.options = options
    }

    /// Checks a raw `clarify` object from the model: plain single-line question (≤ 120 chars, non-empty),
    /// up to 3 de-duplicated chips (≤ 28 chars each, longer ones dropped, forbidden verbs dropped), and
    /// fails the whole answer (nil) if the question or any option carries an address or link (`@`, `://`, `www.`).
    public static func checked(_ raw: [String: Any]) -> OmnibarClarify? {
        guard let rawQ = raw["question"] as? String else { return nil }
        guard !containsLinkOrAddress(rawQ) else { return nil }
        let q = UntrustedText.line(rawQ, max: questionLimit)
        guard !q.isEmpty, !containsLinkOrAddress(q) else { return nil }

        var options: [String] = []
        var seen = Set<String>()
        if let rawOptions = raw["options"] as? [Any] {
            for entry in rawOptions {
                guard let s = entry as? String else { continue }
                if containsLinkOrAddress(s) { return nil }
                // Collapse to one line without silently truncating: an option over 28 chars is dropped, not cut.
                let flat = UntrustedText.line(s, max: 200)
                guard !flat.isEmpty, flat.count <= optionLimit else { continue }
                guard !containsLinkOrAddress(flat) else { return nil }
                guard !OmnibarActionCatalog.isForbiddenName(flat) else { continue }
                let key = flat.lowercased()
                guard seen.insert(key).inserted else { continue }
                options.append(flat)
                if options.count >= maxOptions { break }
            }
            // Still scan any remaining raw options beyond maxOptions so a link/address fails the whole answer.
            for entry in rawOptions {
                if let s = entry as? String, containsLinkOrAddress(s) { return nil }
            }
        }
        return OmnibarClarify(question: q, options: options)
    }

    private static func containsLinkOrAddress(_ s: String) -> Bool {
        let lower = s.lowercased()
        return lower.contains("@") || lower.contains("://") || lower.contains("www.")
    }
}

/// When the mail or feed item arrived, as a fixed set.
public enum OmnibarMailWindow: String, CaseIterable, Sendable, Hashable {
    case today
    case yesterday
    case thisWeek = "this_week"
    case olderThanWeek = "older_than_week"

    static func read(_ raw: String) -> OmnibarMailWindow? {
        let s = raw.lowercased().replacingOccurrences(of: #"[\s-]+"#, with: "_", options: .regularExpression)
        if let w = OmnibarMailWindow(rawValue: s) { return w }
        switch s {
        case "last_7_days", "past_week", "this_week's", "the_last_week": return .thisWeek
        case "older_than_a_week", "older", "older_than_7_days": return .olderThanWeek
        default: return nil
        }
    }

    /// "from today", "from yesterday", "from this week", "older than a week".
    public var phrase: String {
        switch self {
        case .today: "from today"
        case .yesterday: "from yesterday"
        case .thisWeek: "from this week"
        case .olderThanWeek: "older than a week"
        }
    }

    /// The window as a half-open interval of seconds.
    public func range(now: Date, calendar: Calendar) -> Range<Timestamp> {
        let today = calendar.startOfDay(for: now)
        let end = Timestamp(now.timeIntervalSince1970) + 1
        func ts(_ d: Date) -> Timestamp { Timestamp(d.timeIntervalSince1970) }
        switch self {
        case .today:
            return ts(today)..<max(ts(today) + 1, end)
        case .yesterday:
            let y = calendar.date(byAdding: .day, value: -1, to: today) ?? today.addingTimeInterval(-86_400)
            return ts(y)..<ts(today)
        case .thisWeek:
            let start = calendar.dateInterval(of: .weekOfYear, for: now)?.start ?? today.addingTimeInterval(-6 * 86_400)
            return ts(start)..<end
        case .olderThanWeek:
            let cut = calendar.date(byAdding: .day, value: -7, to: now) ?? now.addingTimeInterval(-7 * 86_400)
            return 0..<ts(cut)
        }
    }
}

/// Which mail or feed items a proposal means, as words and fixed values. Never an id.
public struct OmnibarMailFilter: Sendable, Hashable {
    public var from: String?
    public var domain: String?
    /// Where the person asked to look, only when they said ("emails" -> .mail, "feeds" -> .feeds); nil looks in both.
    public var place: OmnibarPlace?
    /// A kind of feed item when said ("videos", "episodes", "posts", "articles").
    public var media: OmnibarFeedMedia?
    public var category: MailCategory?
    public var received: OmnibarMailWindow?
    /// `YYYY-MM-DD`, checked.
    public var since: String?
    public var before: String?
    public var about: String?
    public var unreadOnly: Bool
    public var heldOnly: Bool
    /// Only the newest N matching items (1...mailCap), or nil for all that match.
    public var newest: Int?
    /// The item currently open in the reader ("archive this"); the id is supplied by Swift, never the model.
    public var this: Bool

    public init(from: String? = nil, domain: String? = nil, place: OmnibarPlace? = nil, media: OmnibarFeedMedia? = nil,
                category: MailCategory? = nil, received: OmnibarMailWindow? = nil, since: String? = nil, before: String? = nil,
                about: String? = nil, unreadOnly: Bool = false, heldOnly: Bool = false, newest: Int? = nil, this: Bool = false) {
        self.from = from; self.domain = domain; self.place = place; self.media = media; self.category = category
        self.received = received; self.since = since; self.before = before; self.about = about
        self.unreadOnly = unreadOnly; self.heldOnly = heldOnly; self.newest = newest; self.this = this
    }

    /// Whether the filter names at least one specific sender, domain, media kind, category, day window or subject word.
    /// `place` alone ("in: feeds") does not narrow enough.
    public var hasSpecificCriterion: Bool {
        from != nil || domain != nil || media != nil || category != nil || received != nil || since != nil || before != nil || about != nil
    }

    /// No narrowing criterion: "archive everything" is refused, never resolved to the whole inbox or all feeds. Unread,
    /// held back or `in` alone do not narrow enough; `this` or a bare `newest` up to `maxBareNewest` (10) do.
    public var isEmpty: Bool {
        if this { return false }
        if hasSpecificCriterion { return false }
        if let newest, (1...OmnibarActionCatalog.maxBareNewest).contains(newest) { return false }
        return true
    }

    /// Where this filter may be resolved on this Mac: primary places to search first, and any fallback place when a
    /// named place has no matches.
    public func places(page: AskScope, tool: OmnibarTool = .archiveMail) -> (first: [OmnibarPlace], fallback: [OmnibarPlace]) {
        let pagePlace: OmnibarPlace = page == .feed ? .feeds : .mail
        let otherPlace: OmnibarPlace = pagePlace == .feeds ? .mail : .feeds
        if tool == .trackMail { return ([.mail], []) }
        if media != nil { return ([.feeds], []) }
        if heldOnly || (category != nil && category != .newsletter) { return ([.mail], []) }
        if this { return ([pagePlace], []) }
        if let place {
            return ([place], [place == .mail ? .feeds : .mail])
        }
        // A bare `newest` ("arc the last one") looks only in the current page's place.
        if newest != nil && !hasSpecificCriterion {
            return ([pagePlace], [])
        }
        return ([pagePlace, otherPlace], [])
    }

    /// The arrival interval the filter allows, combining `received`, `since` and `before`.
    public func arrival(now: Date, calendar: Calendar) -> Range<Timestamp> {
        var lo = Timestamp.min, hi = Timestamp.max
        if let received {
            let r = received.range(now: now, calendar: calendar)
            lo = max(lo, r.lowerBound); hi = min(hi, r.upperBound)
        }
        if let since, let d = AgendaExtraction.day(since, zone: calendar.timeZone) { lo = max(lo, Timestamp(d.timeIntervalSince1970)) }
        if let before, let d = AgendaExtraction.day(before, zone: calendar.timeZone) { hi = min(hi, Timestamp(d.timeIntervalSince1970)) }
        return lo < hi ? lo..<hi : lo..<lo
    }
}

// MARK: - Proposals

/// A mail verb with the mail it means.
public struct OmnibarMailProposal: Sendable, Hashable {
    public var tool: OmnibarTool
    public var filter: OmnibarMailFilter
    /// Track only: days to the check-in, 1–30, or nil for the chooser's first choice.
    public var checkInDays: Int?
    /// Track only: nil lets the tracking chooser guess.
    public var trackMode: MailFollowUpMode?

    public init(tool: OmnibarTool, filter: OmnibarMailFilter, checkInDays: Int? = nil, trackMode: MailFollowUpMode? = nil) {
        self.tool = tool; self.filter = filter; self.checkInDays = checkInDays; self.trackMode = trackMode
    }
}

/// A new email, opened in New message only on the reader's click.
public struct OmnibarDraftProposal: Sendable, Hashable {
    /// Words only (a name); empty when the model gave an address or nothing.
    public var to: String
    public var subject: String
    public var body: String

    public init(to: String, subject: String, body: String) { self.to = to; self.subject = subject; self.body = body }
}

/// Something the answer asked for that the catalog does not allow, or a proposal that failed its checks.
public struct OmnibarRefusal: Sendable, Hashable {
    public enum Reason: String, Sendable, Hashable, Error {
        /// Delete, send, move, mark… : not in the catalog.
        case notAllowed
        /// A key or tool the catalog does not have.
        case unknownTool
        /// A mail filter with nothing to narrow it.
        case tooBroad
        /// A field with a value outside its allowed set (an unknown category, a malformed day).
        case badField
        /// A date further back than `maxLookbackDays`.
        case tooOld
    }
    public var tool: String
    public var reason: Reason

    public init(tool: String, reason: Reason) { self.tool = tool; self.reason = reason }
}

/// What the router decided the reader's words are (schema v3).
public enum OmnibarIntent: String, CaseIterable, Sendable, Hashable {
    /// One or more actionable proposals (events, reminders, mail/feed actions, drafts).
    case `do`
    /// A question or search, not something to do: every array is ignored and the words go to Ask.
    case ask
    /// One missing detail prevents any proposal: ask one short question with up to three chips.
    case clarify
    /// Something Counterphase refuses (delete, send, unsubscribe, move): fixed refusal line, nothing proposed.
    case unsupported
}

/// Everything one answer proposed, checked.
public struct OmnibarActionPlan: Sendable, Hashable {
    public var intent: OmnibarIntent
    public var clarify: OmnibarClarify?
    public var agenda: AgendaExtraction
    public var mail: [OmnibarMailProposal]
    public var drafts: [OmnibarDraftProposal]
    public var refused: [OmnibarRefusal]

    public init(intent: OmnibarIntent = .do, clarify: OmnibarClarify? = nil, agenda: AgendaExtraction = AgendaExtraction(),
                mail: [OmnibarMailProposal] = [], drafts: [OmnibarDraftProposal] = [], refused: [OmnibarRefusal] = []) {
        self.intent = intent; self.clarify = clarify; self.agenda = agenda; self.mail = mail; self.drafts = drafts; self.refused = refused
    }

    /// Nothing to show a row for.
    public var isEmpty: Bool { agenda.isEmpty && mail.isEmpty && drafts.isEmpty }

    /// The plain line for what was refused, or nil. Counterphase's words; never the model's.
    public var refusalLine: String? {
        if intent == .unsupported || refused.contains(where: { $0.reason == .notAllowed }) { return OmnibarActionCatalog.notAllowedLine }
        if refused.contains(where: { $0.reason == .tooOld }) { return OmnibarActionCatalog.tooOldLine }
        if refused.contains(where: { $0.reason == .tooBroad }) { return OmnibarActionCatalog.tooBroadLine }
        return nil
    }
}

extension OmnibarActionCatalog {
    public static let notAllowedLine = "Counterphase does not delete, send or move mail from here. Nothing was changed."
    public static let tooOldLine = "That reaches further back than a month; nothing was proposed for it."
    public static let tooBroadLine = "Say which mail: a sender, a kind such as newsletters, or a day. Nothing was changed."
    public static let nothingLine = "Nothing to do in that. Nothing was changed."
}

// MARK: - Validation

extension OmnibarActionCatalog {
    /// One checked proposal, or why it was refused.
    public enum Validated: Sendable, Hashable {
        case mail(OmnibarMailProposal)
        case draft(OmnibarDraftProposal)
        case agenda(AgendaExtraction)
        case refused(OmnibarRefusal)
    }

    /// Reads the one-call answer strictly: a JSON object with `intent` (`do`, `ask`, `unsupported`) and arrays per tool
    /// (`events`, `reminders`, `archive_mail`, `track_mail`, `save_reading_list`, `email_drafts`), or tool calls
    /// (`{"calls": [{"tool", "arguments"}]}`, the MCP shape). Unknown keys are ignored; keys that name a verb the
    /// catalog does not have are refused. Nil when there is no JSON object at all or `intent` is invalid.
    public static func parse(_ text: String, now: Date, calendar: Calendar) -> OmnibarActionPlan? {
        guard let object = AgendaExtraction.jsonObject(text) else { return nil }
        let intent: OmnibarIntent
        if let rawIntent = object["intent"], !(rawIntent is NSNull) {
            guard let s = string(rawIntent)?.lowercased(), let parsed = OmnibarIntent(rawValue: s) else { return nil }
            intent = parsed
        } else {
            intent = .do
        }
        switch intent {
        case .ask:
            return OmnibarActionPlan(intent: .ask)
        case .unsupported:
            return OmnibarActionPlan(intent: .unsupported, refused: [OmnibarRefusal(tool: "intent", reason: .notAllowed)])
        case .clarify:
            guard let rawClarify = object["clarify"] as? [String: Any],
                  let clean = OmnibarClarify.checked(rawClarify) else { return nil }
            return OmnibarActionPlan(intent: .clarify, clarify: clean)
        case .do:
            break
        }
        var plan = OmnibarActionPlan(intent: .do)
        if let agenda = AgendaExtraction.parse(text, localZone: calendar.timeZone) { plan.agenda = capped(agenda) }
        let ignoredKeys: Set<String> = ["intent", "clarify", "events", "reminders"]
        for key in object.keys.sorted() where !ignoredKeys.contains(key) {
            let value = object[key]
            if key == "calls" || key == "tool_calls" {
                for call in (value as? [[String: Any]] ?? []) {
                    let name = (call["tool"] as? String) ?? (call["name"] as? String) ?? ""
                    let args = (call["arguments"] as? [String: Any]) ?? (call["input"] as? [String: Any]) ?? [:]
                    add(validate(tool: name, arguments: args, now: now, calendar: calendar), to: &plan)
                }
                continue
            }
            guard let tool = OmnibarTool.named(key), tool != .agendaItems else {
                if isForbiddenName(key) { plan.refused.append(OmnibarRefusal(tool: key, reason: .notAllowed)) }
                continue
            }
            for entry in (value as? [[String: Any]] ?? []) {
                add(validate(tool: tool.rawValue, arguments: entry, now: now, calendar: calendar), to: &plan)
            }
        }
        plan.mail = Array(plan.mail.prefix(maxMailCommands))
        plan.drafts = Array(plan.drafts.prefix(maxDrafts))
        return plan
    }

    private static func add(_ v: Validated, to plan: inout OmnibarActionPlan) {
        switch v {
        case .mail(let m): plan.mail.append(m)
        case .draft(let d): plan.drafts.append(d)
        case .agenda(let a):
            plan.agenda = capped(AgendaExtraction(events: plan.agenda.events + a.events, reminders: plan.agenda.reminders + a.reminders))
        case .refused(let r): plan.refused.append(r)
        }
    }

    static func capped(_ a: AgendaExtraction) -> AgendaExtraction {
        AgendaExtraction(events: Array(a.events.prefix(maxEvents)), reminders: Array(a.reminders.prefix(maxReminders)))
    }

    /// One tool call, checked: the path an MCP `tools/call` takes, and each entry of the one-call answer.
    public static func validate(tool name: String, arguments: [String: Any], now: Date, calendar: Calendar) -> Validated {
        guard let tool = OmnibarTool.named(name) else {
            return .refused(OmnibarRefusal(tool: name, reason: isForbiddenName(name) ? .notAllowed : .unknownTool))
        }
        switch tool {
        case .agendaItems:
            guard let data = try? JSONSerialization.data(withJSONObject: arguments),
                  let found = AgendaExtraction.parse(String(decoding: data, as: UTF8.self), localZone: calendar.timeZone) else {
                return .refused(OmnibarRefusal(tool: name, reason: .badField))
            }
            return .agenda(capped(found))
        case .emailDraft:
            return .draft(draft(arguments))
        case .archiveMail, .trackMail, .saveReadingList:
            // A verb smuggled into the arguments ("verb": "delete") refuses the call rather than being ignored.
            if let verb = arguments["verb"] as? String, isForbiddenName(verb) {
                return .refused(OmnibarRefusal(tool: name, reason: .notAllowed))
            }
            switch filter(arguments, now: now, calendar: calendar) {
            case .failure(let reason): return .refused(OmnibarRefusal(tool: tool.rawValue, reason: reason))
            case .success(let f):
                var p = OmnibarMailProposal(tool: tool, filter: f)
                if tool == .trackMail {
                    if let d = int(arguments["check_in_days"]), (1...30).contains(d) { p.checkInDays = d }
                    p.trackMode = mode(arguments["mode"])
                }
                return .mail(p)
            }
        }
    }

    /// A tool call as JSON text (the MCP transport's arguments).
    public static func validate(tool name: String, argumentsJSON: String, now: Date, calendar: Calendar) -> Validated {
        guard let args = AgendaExtraction.jsonObject(argumentsJSON) else { return .refused(OmnibarRefusal(tool: name, reason: .badField)) }
        return validate(tool: name, arguments: args, now: now, calendar: calendar)
    }

    static func isForbiddenName(_ name: String) -> Bool {
        let words = name.lowercased().split(whereSeparator: { !$0.isLetter })
        return words.contains { w in forbiddenVerbs.contains(String(w)) }
    }

    static func filter(_ a: [String: Any], now: Date, calendar: Calendar) -> Result<OmnibarMailFilter, OmnibarRefusal.Reason> {
        var f = OmnibarMailFilter()
        f.from = words(a["from"])
        f.about = words(a["about"])
        if let raw = string(a["domain"]) {
            let d = raw.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "@ ."))
            guard d.range(of: #"^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$"#, options: .regularExpression) != nil, d.count <= 100 else {
                return .failure(.badField)
            }
            f.domain = d
        }
        if let raw = string(a["in"]) {
            guard let p = place(raw) else { return .failure(.badField) }
            f.place = p
        }
        if let raw = string(a["media"]) {
            guard let m = media(raw) else { return .failure(.badField) }
            f.media = m
        }
        if let raw = string(a["category"]) {
            guard let c = category(raw) else { return .failure(.badField) }
            f.category = c
        }
        if let raw = string(a["received"]) {
            guard let w = OmnibarMailWindow.read(raw) else { return .failure(.badField) }
            f.received = w
        }
        let earliest = calendar.date(byAdding: .day, value: -maxLookbackDays, to: calendar.startOfDay(for: now)) ?? now
        for key in ["since", "before"] {
            guard let raw = string(a[key]) else { continue }
            guard let day = AgendaExtraction.validDate(raw), let date = AgendaExtraction.day(day, zone: calendar.timeZone) else {
                return .failure(.badField)
            }
            guard date >= earliest else { return .failure(.tooOld) }
            if key == "since" { f.since = day } else { f.before = day }
        }
        f.unreadOnly = a["unread_only"] as? Bool ?? false
        f.heldOnly = a["held_only"] as? Bool ?? false
        if let rawNewest = a["newest"], !(rawNewest is NSNull) {
            if let s = rawNewest as? String, s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || s.lowercased() == "null" {
                f.newest = nil
            } else if let n = int(rawNewest), (1...mailCap).contains(n) {
                f.newest = n
            } else {
                return .failure(.badField)
            }
        }
        f.this = a["this"] as? Bool ?? false
        guard !f.isEmpty else { return .failure(.tooBroad) }
        return .success(f)
    }

    /// Fills Quick Add's day-part default time ("morning", "afternoon" / "in the af", "evening" / "tonight") when the
    /// model returned a day without a clock time and the reader's words for that item name a part of the day.
    public static func applyDayPartDefaults(_ agenda: AgendaExtraction, words: String, settings: QuickAddSettings) -> AgendaExtraction {
        guard !agenda.isEmpty else { return agenda }
        let clauses = OmnibarDumpGate.clauses(words)
        let searchPool = clauses.isEmpty ? [words] : clauses

        func moment(in text: String) -> QuickAddMoment? {
            let lower = text.lowercased()
            if lower.range(of: #"\bmorning\b"#, options: .regularExpression) != nil { return .morning }
            if lower.range(of: #"\b(?:afternoon|(?:in\s+the|this)\s+af)\b"#, options: .regularExpression) != nil { return .afternoon }
            if lower.range(of: #"\b(?:evening|tonight)\b"#, options: .regularExpression) != nil { return .evening }
            return nil
        }

        func clauseMoment(for title: String) -> QuickAddMoment? {
            let titleTokens = Set(title.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init).filter { $0.count >= 3 })
            if !titleTokens.isEmpty {
                var bestClause: String?
                var bestScore = 0
                for clause in searchPool {
                    let tokens = Set(clause.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init))
                    let score = titleTokens.intersection(tokens).count
                    if score > bestScore { bestScore = score; bestClause = clause }
                }
                if let bestClause { return moment(in: bestClause) }
            }
            return searchPool.count == 1 ? moment(in: searchPool[0]) : nil
        }

        var out = agenda
        for i in out.reminders.indices where out.reminders[i].dueDate != nil && out.reminders[i].dueTime == nil {
            if let m = clauseMoment(for: out.reminders[i].title) {
                out.reminders[i].dueTime = settings.time(for: m).text
            }
        }
        for i in out.events.indices where out.events[i].startTime == nil {
            if let m = clauseMoment(for: out.events[i].title) {
                out.events[i].startTime = settings.time(for: m).text
                out.events[i].allDay = false
            }
        }
        return out
    }

    static func draft(_ a: [String: Any]) -> OmnibarDraftProposal {
        var to = words(a["to"]) ?? ""
        // An address, a link or a list never comes from the model: To is filled on this Mac, or left empty.
        if to.contains("@") || to.contains("://") || to.lowercased().hasPrefix("www.") || to.contains(",") || to.contains(";") { to = "" }
        let subject = string(a["subject"]).map { UntrustedText.line($0, max: subjectLimit) } ?? ""
        let body = string(a["body"]).map { UntrustedText.block($0, max: bodyLimit) } ?? ""
        return OmnibarDraftProposal(to: to, subject: subject, body: body)
    }

    /// Plain words, one line, capped; nil for empty, "null", or a word that means "everything".
    static func words(_ value: Any?) -> String? {
        guard let s = string(value) else { return nil }
        let w = AgendaExtraction.clean(s, limit: wordLimit) ?? ""
        let everything: Set<String> = ["all", "any", "anyone", "anybody", "everyone", "everybody", "everything", "*", "all mail",
                                       "all senders", "anything", "inbox", "my inbox", "the inbox", "all feeds", "my feeds", "the feeds"]
        guard !w.isEmpty, !everything.contains(w.lowercased()) else { return nil }
        return w
    }

    static func string(_ value: Any?) -> String? {
        guard let s = value as? String else { return nil }
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty || t.lowercased() == "null" ? nil : t
    }

    static func int(_ value: Any?) -> Int? {
        if let i = value as? Int { return i }
        if let d = value as? Double, d == d.rounded() { return Int(d) }
        if let s = value as? String { return Int(s) }
        return nil
    }

    static func place(_ raw: String) -> OmnibarPlace? {
        let s = raw.lowercased().trimmingCharacters(in: .whitespaces)
        if let p = OmnibarPlace(rawValue: s) { return p }
        switch s {
        case "feed": return .feeds
        case "inbox": return .mail
        default: return nil
        }
    }

    static func media(_ raw: String) -> OmnibarFeedMedia? {
        let s = raw.lowercased().trimmingCharacters(in: .whitespaces)
        if let m = OmnibarFeedMedia(rawValue: s) { return m }
        switch s {
        case "videos": return .video
        case "podcasts", "episode", "episodes": return .podcast
        case "posts": return .post
        case "articles": return .article
        default: return nil
        }
    }

    static func category(_ raw: String) -> MailCategory? {
        let s = raw.lowercased().trimmingCharacters(in: .whitespaces)
        if let c = MailCategory(rawValue: s) { return c }
        switch s {
        case "newsletters": return .newsletter
        case "promotions", "promo", "promos", "marketing": return .promotion
        case "receipts", "invoices", "orders": return .receipt
        case "notifications", "alerts": return .notification
        case "deliveries", "delivery updates", "shipping": return .delivery
        default: return nil
        }
    }

    static func mode(_ value: Any?) -> MailFollowUpMode? {
        guard let s = string(value)?.lowercased() else { return nil }
        if ["waiting", "reply", "waiting_for_reply", "waiting on a reply"].contains(s) { return .waitingForReply }
        if ["action", "todo", "to-do", "to do", "something to do"].contains(s) { return .action }
        return nil
    }
}

// MARK: - The words that send a dump here

extension OmnibarActionCatalog {
    private static let politeLead = #"^(?:(?:please|pls|can\s+you|could\s+you|would\s+you|kindly|also|and|then|and\s+then)\s+)*"#
    private static let triageVerb = #"(?:archive|file\s+away|clear(?:\s+out)?|track|follow\s+up\s+on|keep\s+(?:an\s+eye|track)\s+on|watch|save|read\s+later|put|add|move)"#
    private static let mailNoun = #"\b(?:newsletters?|e-?mails?|mails?|messages?|promotions?|promos?|receipts?|notifications?|deliver(?:y|ies)|inbox|reading\s+list)\b"#
    private static let feedNoun = #"\b(?:posts?|videos?|episodes?|podcasts?|articles?|items?|feeds?)\b"#
    private static let itemNoun = #"\b(?:newsletters?|e-?mails?|mails?|messages?|promotions?|promos?|receipts?|notifications?|deliver(?:y|ies)|inbox|reading\s+list|posts?|videos?|episodes?|podcasts?|articles?|items?|feeds?)\b"#
    private static let forbiddenVerb = #"(?:delete|trash|erase|purge|empty|send|mark|unsubscribe(?:\s+from)?)"#

    /// The text, cut into clauses (line breaks, semicolons, sentence ends, commas, "and then", "also").
    public static func clauses(_ text: String) -> [String] {
        let marked = text.replacingOccurrences(of: #"(?i)(?:\n|;|(?<=[.!?])\s+|,\s*(?:and\s+(?:then\s+)?)?|\s+and\s+then\s+|\s+also\s+|\s+and\s+(?=(?:please\s+)?(?:archive|track|save|write|email|e-mail|remind|add|put|file|clear|read\s+later)\b))"#,
                                              with: "\u{1F}", options: .regularExpression)
        return marked.split(separator: "\u{1F}")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".!?")))
                .replacingOccurrences(of: #"^(?:and\s+then|and|also|then)\s+"#, with: "", options: [.regularExpression, .caseInsensitive]) }
            .filter { !$0.isEmpty }
    }

    /// The clause leads with a triage verb and is about mail or feed items: "archive today's newsletters",
    /// "archive the North News posts", "track the plumber email", "save the Acme newsletters to my reading list".
    public static func isMailCommand(_ clause: String) -> Bool {
        let c = clause.trimmingCharacters(in: .whitespacesAndNewlines)
        guard c.range(of: politeLead + triageVerb + #"\b"#, options: [.regularExpression, .caseInsensitive]) != nil else { return false }
        return c.range(of: itemNoun, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The clause asks to delete, send or mark mail or feed items: refused here, before any model call.
    public static func isForbiddenMailCommand(_ clause: String) -> Bool {
        let c = clause.trimmingCharacters(in: .whitespacesAndNewlines)
        guard c.range(of: politeLead + forbiddenVerb + #"\b"#, options: [.regularExpression, .caseInsensitive]) != nil else { return false }
        // "send an email to Priya" is a draft, which Ask's own readers open (never sent); only mail already here counts.
        if AskActionValidator.directEmail(c) != nil { return false }
        return c.range(of: itemNoun, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The words go to the action catalog: a clause is a mail command, or a dump of two or more requests includes a
    /// new email. A plain question, a single reminder or a single email keeps today's route. Agenda-only dumps are
    /// left to the review sheet's own gate.
    public static func gate(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !Omnibar.isOperatorSearch(t), !t.hasSuffix("?") else { return false }
        let parts = clauses(t)
        if parts.contains(where: isMailCommand) { return true }
        guard parts.count >= 2 else { return false }
        let drafts = parts.filter(isDraftClause).count
        let agenda = parts.filter { AskActionValidator.directQuickAdd($0) != nil }.count
        return drafts >= 1 && drafts + agenda >= 2
    }

    /// The clause asks for a new email: Ask's own reader ("write an email to Sam", "email Priya about…") or
    /// "write to Priya…", "drop Sam a line…".
    public static func isDraftClause(_ clause: String) -> Bool {
        let c = clause.trimmingCharacters(in: .whitespacesAndNewlines)
        if AskActionValidator.directEmail(c) != nil { return true }
        return c.range(of: politeLead + #"(?:write|message)\s+to\s+\S+|"# + politeLead + #"drop\s+\S+\s+a\s+(?:line|note)\b"#,
                       options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Every clause asks for something the catalog does not have ("delete all my newsletters"): the plain refusal, with
    /// no model call. Nil when anything in the text could still be proposed.
    public static func refusedOutright(_ text: String) -> String? {
        let parts = clauses(text)
        guard !parts.isEmpty, parts.contains(where: isForbiddenMailCommand) else { return nil }
        let rest = parts.filter { !isForbiddenMailCommand($0) }
        return rest.isEmpty ? notAllowedLine : nil
    }

    /// Deterministic fallback for a clear single-clause mail command (e.g. "archive today's ben thompson newsletter")
    /// when the model returns an empty plan or is unavailable. Never fires on forbidden verbs or empty filters.
    public static func directMailProposal(_ text: String) -> OmnibarMailProposal? {
        let parts = clauses(text)
        guard parts.count == 1, let clause = parts.first, isMailCommand(clause), !isForbiddenMailCommand(clause) else { return nil }
        let lower = clause.lowercased()
        let tool: OmnibarTool
        if lower.range(of: politeLead + #"(?:archive|file\s+away|clear(?:\s+out)?)\b"#, options: .regularExpression) != nil {
            tool = .archiveMail
        } else if lower.range(of: politeLead + #"(?:track|follow\s+up\s+on|keep\s+(?:an\s+eye|track)\s+on|watch)\b"#, options: .regularExpression) != nil {
            tool = .trackMail
        } else if lower.range(of: politeLead + #"(?:save|read\s+later|put|add|move)\b"#, options: .regularExpression) != nil,
                  lower.contains("read") || lower.contains("reading list") || lower.contains("later") {
            tool = .saveReadingList
        } else {
            return nil
        }

        var f = OmnibarMailFilter()
        if lower.range(of: #"\btoday(?:'s|s)?\b"#, options: .regularExpression) != nil {
            f.received = .today
        } else if lower.range(of: #"\byesterday(?:'s|s)?\b"#, options: .regularExpression) != nil {
            f.received = .yesterday
        } else if lower.range(of: #"\b(?:this\s+week(?:'s)?|past\s+week|last\s+7\s+days)\b"#, options: .regularExpression) != nil {
            f.received = .thisWeek
        } else if lower.range(of: #"\bolder\s+than\s+(?:a\s+week|7\s+days)\b"#, options: .regularExpression) != nil {
            f.received = .olderThanWeek
        }
        if lower.range(of: #"\bunread\b"#, options: .regularExpression) != nil { f.unreadOnly = true }
        if lower.range(of: #"\bheld(?:\s+back)?\b"#, options: .regularExpression) != nil { f.heldOnly = true }

        let catMap: [(String, MailCategory)] = [
            (#"\bnewsletters?\b"#, .newsletter),
            (#"\b(?:promotions?|promos?|marketing)\b"#, .promotion),
            (#"\b(?:receipts?|invoices?|orders?)\b"#, .receipt),
            (#"\b(?:notifications?|alerts?)\b"#, .notification),
            (#"\b(?:deliver(?:y|ies)|shipping)\b"#, .delivery),
        ]
        for (pat, cat) in catMap {
            if lower.range(of: pat, options: .regularExpression) != nil { f.category = cat; break }
        }

        // Feed media kinds when named explicitly; "posts" and "items" leave media and place nil for cross-place lookup.
        if f.category == nil {
            let mediaMap: [(String, OmnibarFeedMedia)] = [
                (#"\bvideos?\b"#, .video),
                (#"\b(?:podcasts?|episodes?)\b"#, .podcast),
                (#"\barticles?\b"#, .article),
            ]
            for (pat, m) in mediaMap {
                if lower.range(of: pat, options: .regularExpression) != nil { f.media = m; break }
            }
        }

        // Strip command verbs, time words, mail/feed nouns, and filler words to extract any named sender/source.
        var rest = lower
        let stripPatterns = [
            politeLead + triageVerb + #"\b"#,
            #"\b(?:to\s+(?:my\s+)?reading\s+list|for\s+later|read\s+later)\b"#,
            #"\b(?:from\s+)?(?:today(?:'s|s)?|yesterday(?:'s|s)?|this\s+week(?:'s)?|past\s+week|last\s+7\s+days|older\s+than\s+(?:a\s+week|7\s+days))\b"#,
            #"\b(?:unread|held(?:\s+back)?|inbox|in\s+my\s+inbox|in\s+(?:my\s+)?feeds?)\b"#,
            mailNoun,
            feedNoun,
            #"\b(?:all|any|the|my|our|this|that|these|those|from|by|of|for|about|please|pls)\b"#,
        ]
        for pat in stripPatterns {
            rest = rest.replacingOccurrences(of: pat, with: " ", options: .regularExpression)
        }
        let cleaned = rest.split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "." && $0 != "-" })
            .map(String.init)
            .filter { $0.count >= 2 }
            .joined(separator: " ")
        if !cleaned.isEmpty { f.from = String(cleaned.prefix(wordLimit)) }
        guard !f.isEmpty else { return nil }
        return OmnibarMailProposal(tool: tool, filter: f)
    }
}

// MARK: - The prompt

/// What one dump's parse call is given: the words, the clock, names, whether an item is open, and any clarify turns.
/// No mail, feed or article text.
public struct OmnibarActionRequest: Sendable, Hashable {
    public var words: String
    public var now: Date
    public var timeZoneIdentifier: String
    public var page: AskScope
    /// Names of the reader's calendars and reminder lists (they can come from a shared calendar: fenced).
    public var calendars: [String]
    public var lists: [String]
    /// Whether an item is currently open in the reader (boolean only; never its subject, sender, body or id).
    public var hasOpenItem: Bool
    /// Earlier clarifying questions and the reader's answers for this request (empty on the first call).
    public var clarifications: [OmnibarClarifyTurn]

    public init(words: String, now: Date, timeZone: TimeZone, page: AskScope, calendars: [String] = [], lists: [String] = [],
                hasOpenItem: Bool = false, clarifications: [OmnibarClarifyTurn] = []) {
        self.words = words; self.now = now; self.timeZoneIdentifier = timeZone.identifier; self.page = page
        self.calendars = calendars; self.lists = lists; self.hasOpenItem = hasOpenItem; self.clarifications = clarifications
    }
}

public enum OmnibarActionPrompt {
    public static let version = "omnibar-actions-v3"
    public static let fenceName = "NAMES"
    /// Output budgets.
    public static let maxTokensLocal = 900
    public static let maxTokensHosted = 1_500

    public static func system(fence: UntrustedFence) -> String {
        """
        Turn what one person typed or dictated into Counterphase proposals (mail, feeds, agenda). You only propose; nothing happens until they click. Reply with one JSON object matching the schema. Every key is required; "intent" is first ("do", "ask", "clarify", "unsupported"); use [] for empty arrays.
        People type fast: "arc"=archive, "tmr"=tomorrow, "af"=afternoon, "nl"=newsletter.
        Question/search -> "intent": "ask", [], "clarify": null.
        There is no delete, no send (draft only via "email_drafts"), no move, no mark, no unsubscribe -> "intent": "unsupported", [], "clarify": null; never convert it.
        Missing one detail -> "intent": "clarify" with 1 question (<=12 words) and <=3 short clickable options; else "clarify": null.
        Never ask to confirm, mail vs feeds, or which item: the app shows matches. If one reading is reasonable, propose it.
        When "intent" is "do":
        - "events", "reminders": YYYY-MM-DD from today, HH:mm (24h); omit unsaid fields.
        - "archive", "save_reading_list": mail and feed items (posts, videos, podcasts, articles). "clear"=archive. Set "in" to "mail"/"feeds" only when said; else null (app checks both).
        - "track_mail": track and archive one email until check_in_days (mode: waiting/action).
        - "email_drafts": "to" is the name as said, never an email address; plain "subject" and "body" in their language, no sign-off.
        You never see the person's mail or feeds. Filters: "from" (sender/source), "domain", "in", "media", "category", "received", "since"/"before" (YYYY-MM-DD), "about" (subject/title), "unread_only", "held_only", "newest" (1-100/null), "this" (true only if an item is open and they say "this"/"it"). Null when unsaid; never write an id.
        Examples: "archive all the North News posts" -> archive from "North News", in null. "clear today's YouTube videos" -> archive media "video", received "today". "save the latest Ada video to read later" -> save_reading_list from "Ada", media "video", newest 1. "arc the last email" -> archive newest 1, this false. "archive this" (open) -> archive this true. "set up lunch with Ada" -> clarify "When is lunch with Ada?", options "Tomorrow", "Friday", "Next week".
        \(fence.rule) Calendar and list names only.
        """
    }

    public static func user(_ r: OmnibarActionRequest, fence: UntrustedFence, local: Bool = false) -> String {
        let tz = TimeZone(identifier: r.timeZoneIdentifier) ?? .current
        var s = "Today is \(AskPrompt.nowLine(r.now, timeZone: tz)). Time zone: \(tz.identifier).\n"
        s += "Page: \(page(r.page)).\n"
        s += "Open item: \(r.hasOpenItem ? "yes" : "no").\n"
        let names = [
            r.calendars.isEmpty ? nil : "Calendars: " + r.calendars.prefix(20).map { AskFence.clean($0, 60) }.joined(separator: ", "),
            r.lists.isEmpty ? nil : "Reminder lists: " + r.lists.prefix(20).map { AskFence.clean($0, 60) }.joined(separator: ", "),
        ].compactMap { $0 }
        if !names.isEmpty { s += fence.wrap(names.joined(separator: "\n")) + "\n" }
        s += "The person said:\n" + UntrustedText.block(r.words, max: OmnibarActionCatalog.wordsLimit)
        for turn in r.clarifications {
            s += "\nYou asked: " + UntrustedText.line(turn.question, max: OmnibarClarify.questionLimit)
            s += "\nThey answered: " + UntrustedText.line(turn.answer, max: OmnibarActionCatalog.clarifyAnswerLimit)
        }
        let maxTurns = local ? OmnibarActionCatalog.maxClarifyTurnsLocal : OmnibarActionCatalog.maxClarifyTurnsHosted
        if !r.clarifications.isEmpty, r.clarifications.count >= maxTurns {
            s += "\nDo not ask again. Answer \"do\", \"ask\" or \"unsupported\"."
        }
        return s
    }

    static func page(_ scope: AskScope) -> String {
        switch scope {
        case .mail: "Mail"
        case .agenda: "Agenda"
        case .brief: "Brief"
        case .feed: "Feeds"
        }
    }

    /// The schema for the one call: `intent` first, `clarify` second, then arrays per kind, every field required and
    /// nullable, no `oneOf`, no field descriptions (the prompt explains every field; `inputSchemaJSON` for MCP keeps
    /// them). Shares the item filter via `$defs` so the schema stays lean. `compact` drops the event fields an
    /// on-device model rarely needs (zone, call service, notes).
    public static func schemaJSON(compact: Bool = false) -> String {
        let filter = objectSchema(OmnibarActionCatalog.filterFields, described: false)
        let trackFields = OmnibarActionCatalog.definition(.trackMail).fields.filter { $0.name != "in" && $0.name != "media" }
        let track = objectSchema(trackFields, described: false)
        let draft = objectSchema(OmnibarActionCatalog.definition(.emailDraft).fields, described: false)
        let keys = ["intent", "clarify", "events", "reminders", "archive", "track_mail", "save_reading_list", "email_drafts"]
        let props = [
            #""intent":{"type":"string","enum":["do","ask","clarify","unsupported"]}"#,
            #""clarify":{"type":["object","null"],"additionalProperties":false,"required":["question","options"],"properties":{"question":{"type":"string"},"options":{"type":"array","items":{"type":"string"}}}}"#,
            #""events":"# + eventsSchema(compact: compact),
            #""reminders":"# + remindersSchema,
            ##""archive":{"type":"array","items":{"$ref":"#/$defs/filter"}}"##,
            #""track_mail":{"type":"array","items":"# + track + "}",
            ##""save_reading_list":{"type":"array","items":{"$ref":"#/$defs/filter"}}"##,
            #""email_drafts":{"type":"array","items":"# + draft + "}",
        ]
        return #"{"type":"object","additionalProperties":false,"$defs":{"filter":"# + filter
            + #"},"required":["# + keys.map(quote).joined(separator: ",")
            + #"],"properties":{"# + props.joined(separator: ",") + "}}"
    }

    static func eventsSchema(compact: Bool) -> String {
        var required = ["title", "date", "start_time", "end_time", "all_day", "location"]
        var props = [#""title":{"type":"string"}"#, #""date":{"type":"string"}"#, #""start_time":{"type":["string","null"]}"#,
                     #""end_time":{"type":["string","null"]}"#, #""all_day":{"type":"boolean"}"#, #""location":{"type":["string","null"]}"#]
        if !compact {
            required += ["time_zone", "call_platform", "notes"]
            props += [#""time_zone":{"type":["string","null"]}"#, #""call_platform":{"type":["string","null"]}"#, #""notes":{"type":["string","null"]}"#]
        }
        return #"{"type":"array","items":{"type":"object","additionalProperties":false,"required":["# + required.map(quote).joined(separator: ",")
            + #"],"properties":{"# + props.joined(separator: ",") + "}}}"
    }

    static let remindersSchema = #"{"type":"array","items":{"type":"object","additionalProperties":false,"required":["title","due_date","due_time"],"properties":{"title":{"type":"string"},"due_date":{"type":["string","null"]},"due_time":{"type":["string","null"]}}}}"#

    static func objectSchema(_ fields: [OmnibarToolField], described: Bool = true) -> String {
        let props = fields.map { f -> String in
            let type: String
            switch f.kind {
            case .string: type = f.nullable ? #"{"type":["string","null"]"# : #"{"type":"string""#
            case .integer: type = f.nullable ? #"{"type":["integer","null"]"# : #"{"type":"integer""#
            case .boolean: type = #"{"type":"boolean""#
            case .oneOf(let values):
                let list = values.map(quote) + (f.nullable ? ["null"] : [])
                type = (f.nullable ? #"{"type":["string","null"]"# : #"{"type":"string""#) + #","enum":["# + list.joined(separator: ",") + "]"
            case .objects: type = #"{"type":"array","items":{"type":"object"}"#
            }
            let tail = described ? #","description":"# + quote(f.meaning) + "}" : "}"
            return quote(f.name) + ":" + type + tail
        }
        return #"{"type":"object","additionalProperties":false,"required":["# + fields.map { quote($0.name) }.joined(separator: ",")
            + #"],"properties":{"# + props.joined(separator: ",") + "}}"
    }

    static func quote(_ s: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: [s])) ?? Data("[\"\"]".utf8)
        let arr = String(decoding: data, as: UTF8.self)
        return String(arr.dropFirst().dropLast())
    }
}
