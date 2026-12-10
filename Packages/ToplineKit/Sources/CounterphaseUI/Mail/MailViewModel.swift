// State for the Mail tab: the rows, which groups are open, the selection, the open message and the
// keyboard. Mail arrives as `[MailItem]` (fixtures until M2 and M6); every change goes through `MailActions`.

import Foundation
import NaturalLanguage
import Observation
import CounterphaseCore
import CounterphaseModels
import CounterphaseMail

/// A key the shell passes on, already decoded from the platform event.
public enum ShellKey: Equatable, Sendable {
    case down, up, left, right, enter, escape
    case char(Character)
}

/// A proposal shown in grey. It lives here, never in `ReplyCompose.text`, so autosave, Save and Send cannot reach it.
public struct ReplyGhost: Equatable, Sendable {
    /// The whole reply as it would read once accepted (greeting and closing included unless left out).
    public var text: String
    /// ⌘J: shown below the reader's notes; accepting replaces the notes with it.
    public var below: Bool
    /// What it answers ("Thursday works", "Your words", "Written out").
    public var label: String
    public init(text: String, below: Bool = false, label: String) { self.text = text; self.below = below; self.label = label }
}

/// A saved person, email assistant, Mac Contact, or recent mail correspondent shown in quick recipient pickers and autocomplete.
public struct QuickRecipient: Equatable, Hashable, Sendable, Identifiable {
    public enum Kind: String, Equatable, Hashable, Sendable { case agent, person, contact, recent }
    public var id: String { "\(kind.rawValue):\(address.lowercased())" }
    public var name: String
    public var address: String
    public var kind: Kind
    public var symbol: String

    public init(name: String, address: String, kind: Kind, symbol: String) {
        self.name = name
        self.address = address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self.kind = kind
        self.symbol = symbol
    }

    public var badge: String {
        switch kind {
        case .agent: "Agent"
        case .person: "Favourite"
        case .contact: "Contacts"
        case .recent: "Recent"
        }
    }
}

/// A brand-new outgoing message composed from scratch (not a reply).
public struct NewMailCompose: Equatable, Sendable {
    public var session: String = UUID().uuidString
    public var fromOptions: [ReplyFromOption] = []
    public var fromAccountID: String?
    public var fromAddress: String?
    public var to: [String] = []
    public var cc: [String] = []
    public var bcc: [String] = []
    public var showCcBcc = false
    public var subject = ""
    public var text = ""
    public var html: String? = nil
    public var attachments: [OutgoingAttachment] = []
    public var inlineImages: [OutgoingAttachment] = []
    public var phase: ReplyCompose.Phase = .writing
    public var notice: String? = nil
    /// Non-nil when this composer was opened by Forward (`MailViewModel.startForward`), so a completed send records
    /// the forward on the original email and displays it in the list and conversation chain.
    public var forwardedItemID: Int64? = nil
    /// "If no reply, track (+2d)": off by default; on, the message gets a Message-ID known before sending
    /// (`trackMessageID`) and a Waiting tracker on it once it has left.
    public var trackIfNoReply = false

    public init(fromOptions: [ReplyFromOption] = [], to: [String] = [], subject: String = "") {
        self.fromOptions = fromOptions
        self.fromAccountID = fromOptions.first?.accountID
        self.fromAddress = fromOptions.first?.address
        self.to = to
        self.subject = subject
    }

    public var showsFromPicker: Bool { fromOptions.count > 1 }
    public var canSend: Bool {
        guard let opt = selectedFrom else { return false }
        return opt.canSend
    }
    public var selectedFrom: ReplyFromOption? {
        if let id = fromAccountID, let addr = fromAddress,
           let exact = fromOptions.first(where: { $0.accountID == id && $0.address == addr }) { return exact }
        if let id = fromAccountID, let match = fromOptions.first(where: { $0.accountID == id }) { return match }
        return fromOptions.first
    }
    public var displayFromAddress: String { selectedFrom?.address ?? fromAddress ?? "" }
    public var isEditable: Bool {
        switch phase {
        case .writing, .failed: true
        default: false
        }
    }
    public var totalAttachmentBytes: Int {
        attachments.reduce(0) { $0 + $1.data.count } + inlineImages.reduce(0) { $0 + $1.data.count }
    }
    public var hasBodyContent: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty || !inlineImages.isEmpty
    }
    public var sendBlocker: SendBlocker? {
        let effectiveBody = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (!attachments.isEmpty || !inlineImages.isEmpty) ? "attachment" : text
        return SendReadiness.check(to: to, cc: cc, bcc: bcc, body: effectiveBody, canRoute: canSend)
    }

    public func request(signature: String = "") -> NewMessageRequest {
        let plainBody = signedPlain(signature: signature)
        let fullHTML: String? = html.flatMap { raw in
            let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return nil }
            return MIMEBuilder.appendSignatureHTML(t, signature: signature)
        }
        return NewMessageRequest(
            to: to, cc: cc, bcc: bcc, subject: subject, plain: plainBody, html: fullHTML,
            attachments: attachments, inlineImages: inlineImages, fromAddress: selectedFrom?.address,
            messageID: trackIfNoReply ? trackMessageID : nil
        )
    }

    /// The Message-ID a tracked new message is sent with: the session and the sending domain, so replies thread to it.
    public var trackMessageID: String? {
        let domain = (selectedFrom?.address ?? fromAddress ?? "").split(separator: "@").last.map(String.init) ?? ""
        guard !domain.isEmpty else { return nil }
        return NewMessageRequest.cleanID(session.lowercased() + "@" + domain)
    }

    private func signedPlain(signature: String) -> String {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let sig = signature.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sig.isEmpty, !body.contains(sig) else { return body }
        return body.isEmpty ? "-- \n" + sig : body + "\n\n-- \n" + sig
    }
}

/// One send-capable account/address choice for the reply box's From picker (F1).
public struct ReplyFromOption: Equatable, Hashable, Sendable, Identifiable {
    public var accountID: String
    public var address: String
    public var canSend: Bool
    public var id: String { accountID + ":" + address.lowercased() }

    public init(accountID: String, address: String, canSend: Bool = true) {
        self.accountID = accountID
        self.address = address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self.canSend = canSend
    }
}

/// The reply box in the reader: Send (after an undo pause) or Save to Drafts, both on the reader's explicit action.
public struct ReplyCompose: Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case writing
        case saving
        /// Saved and read back; the link shows it in Apple Mail.
        case saved(openInMail: URL?)
        /// Send was pressed: nothing leaves until `until`; Undo puts the reply back exactly as it was.
        case pendingSend(until: Date)
        /// The pause ran out; the message is being handed to the mail server.
        case sending
        case sent(openInMail: URL?)
        /// The connection dropped while sending: it may have gone. Never sent again from this box; check Sent.
        case uncertain
        case failed(String)
    }

    public enum Mode: String, Equatable, Sendable, Codable { case reply, replyAll }

    /// What the model is busy with, for the working indicators.
    public enum Working: Equatable, Sendable { case instruction, writeOut }

    public var itemID: Int64
    /// This compose session. A model answer started for another session or body revision is dropped; a session whose
    /// send was uncertain can never send again.
    public var session: String
    /// Bumped on every change to the text, so a late model answer never lands on text the reader typed.
    public var revision = 0
    /// Recipients, as addresses.
    public var to: [String]
    public var cc: [String] = []
    public var bcc: [String] = []
    /// Cc and Bcc rows are shown (always when either has someone).
    public var showCcBcc = false
    public var subject: String
    public var mode: Mode = .reply
    /// Reply all reaches someone Reply does not.
    public var canReplyAll = false
    /// The reader's own text. Never contains the grey proposal.
    public var text: String
    /// The original, quoted below the reply; shown folded.
    public var quote: String = ""
    public var quoteShown = false
    /// Esc on a reply with text asks before throwing it away.
    public var confirmingDiscard = false
    public var phase: Phase

    // Reply drafting
    /// The answer choices (≤ 3 shown), from the summary or the local Thanks / Got it.
    public var choices: [ReplyCandidate] = []
    /// The open question, in the instruction line.
    public var question = ""
    /// Which choice the grey proposal shows (0-based).
    public var chosen: Int?
    public var ghost: ReplyGhost?
    /// The view says whether all of the proposal is on screen; ⌘↩ never accepts what the reader has not seen.
    public var ghostFullyVisible = true
    public var working: Working?
    /// "Other…": the one line "What would you like to say?".
    public var instructionOpen = false
    public var instruction = ""
    /// After accepting a proposal: the voice margin and "Drafted by Counterphase" until the first edit.
    public var draftedByCounterphase = false
    /// The proposal the reader accepted, as shown, kept through their edits: on send, it and what went teach
    /// Counterphase how they write (`ReplyStyleLearner`). Nil when the reply was written from scratch.
    public var proposed: String?
    /// The learned style card the proposal on screen (or just accepted) was written with: "Written in your style",
    /// and the card on hover.
    public var styleCard: String?
    /// The reader's notes before ⌘J's reply replaced them, until the first edit ("Put my notes back").
    public var notesBefore: String?
    /// Where the editor should put the caret next (consumed by the view).
    public var caret: Int?
    /// Where the editor should select next (a gap), consumed by the view.
    public var selection: NSRange?
    /// One short line under the editor ("Read the whole reply first").
    public var notice: String?
    /// The account can send; without it the box offers Save to Drafts only.
    public var canSend = false
    /// The mail can be archived after sending (in the inbox and not filed under a Gmail label).
    public var canArchive = false
    /// Send-capable account/address choices available to send this reply from. The From menu shows only when > 1.
    public var fromOptions: [ReplyFromOption] = []
    /// Account id selected to send this reply from (nil = receiving account / its Settings default).
    public var fromAccountID: String?
    /// Sending address selected for this reply (nil = default address of the sending account).
    public var fromAddress: String?
    /// Rich HTML body exported by `ComposeEditorController` (nil for plain replies).
    public var html: String?
    /// Attached files carried with the reply.
    public var attachments: [OutgoingAttachment] = []
    /// Inline pasted/inserted images & GIFs referenced via `cid:` in `html`.
    public var inlineImages: [OutgoingAttachment] = []
    /// "If no reply, track (+2d)": off by default; on, sending writes a Waiting tracker once the mail has left.
    public var trackIfNoReply = false

    /// Total bytes of attachments + inline images.
    public var totalAttachmentBytes: Int {
        attachments.reduce(0) { $0 + $1.data.count } + inlineImages.reduce(0) { $0 + $1.data.count }
    }

    /// Show the From menu only when more than one send-capable account or address exists.
    public var showsFromPicker: Bool { fromOptions.count > 1 }

    /// The currently selected From address for display.
    public var displayFromAddress: String {
        if let addr = fromAddress, !addr.isEmpty { return addr }
        if let id = fromAccountID, let match = fromOptions.first(where: { $0.accountID == id }) { return match.address }
        return fromOptions.first?.address ?? ""
    }

    /// "Draft with Counterphase" is running (any model wait).
    public var suggesting: Bool { working != nil }

    public init(itemID: Int64, to: [String], cc: [String] = [], subject: String = "", mode: Mode = .reply, canReplyAll: Bool = false,
                text: String = "", quote: String = "", phase: Phase = .writing, session: String = UUID().uuidString) {
        self.itemID = itemID; self.to = to; self.cc = cc; self.subject = subject; self.mode = mode; self.canReplyAll = canReplyAll
        self.text = text; self.quote = quote; self.phase = phase; self.session = session
        showCcBcc = !cc.isEmpty
    }

    public var canSave: Bool {
        hasContent && !to.isEmpty && isEditable
    }
    public var isSaved: Bool { if case .saved = phase { true } else { false } }
    public var isSent: Bool { if case .sent = phase { true } else { false } }
    /// Finished: saved, sent, or sent with an uncertain outcome. The box shows the result instead of the editor.
    public var isDone: Bool {
        switch phase {
        case .saved, .sent, .uncertain: true
        default: false
        }
    }
    /// The reader may still change the reply (not saving, not waiting to send, not done).
    public var isEditable: Bool {
        switch phase {
        case .writing, .failed: true
        default: false
        }
    }
    public var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    public var hasContent: Bool { hasText || !attachments.isEmpty || !inlineImages.isEmpty }
    public var bodyEmpty: Bool { !hasContent }

    /// Why Send is not available yet, or nil.
    public var sendBlocker: SendBlocker? {
        if !hasText && (!attachments.isEmpty || !inlineImages.isEmpty) {
            return SendReadiness.check(to: to, cc: cc, bcc: bcc, body: "attachment", canRoute: canSend)
        }
        return SendReadiness.check(to: to, cc: cc, bcc: bcc, body: text, canRoute: canSend)
    }

    public var keyState: ComposeKeyState {
        ComposeKeyState(bodyEmpty: bodyEmpty, hasGhost: ghost != nil, ghostFullyVisible: ghostFullyVisible,
                        choices: min(choices.count, 3), hasGaps: ReplyGaps.count(in: text) > 0, canSend: canSend,
                        canArchive: canArchive)
    }

    /// What goes to the guarded writer. The quoted original is added there, below the text; the signature once.
    public func request(signature: String = "") -> ReplyRequest {
        ReplyRequest(text: text.trimmingCharacters(in: .whitespacesAndNewlines), to: to, cc: cc, bcc: bcc,
                     subject: subject.isEmpty ? nil : subject, signature: signature,
                     fromAccountID: fromAccountID, fromAddress: fromAddress,
                     html: html, attachments: attachments, inlineImages: inlineImages)
    }
}

/// What a drafting call is asked to do.
public struct ReplyDraftAsk: Equatable, Sendable {
    public var intent: String?
    public var instruction: String?
    public var gist: String?
    public var question: String?
    public init(intent: String? = nil, instruction: String? = nil, gist: String? = nil, question: String? = nil) {
        self.intent = intent; self.instruction = instruction; self.gist = gist; self.question = question
    }
}

/// A send waiting out its undo pause. Kept apart from the reader so closing the mail does not cancel it.
public struct PendingSend: Equatable, Sendable {
    public var itemID: Int64
    /// The box exactly as it was when Send was pressed; Undo puts it back.
    public var snapshot: ReplyCompose
    public var until: Date
    public var phase: Phase
    /// Archive the thread after the send commits (Send & archive, ⇧⌘↩, or Settings → Archive after I reply).
    public var archiveAfter: Bool = false
    /// True once the follow-up archive succeeded after the send committed.
    public var archived: Bool = false
    /// True when the follow-up archive can be undone with Z / Undo.
    public var canUndoArchive: Bool = false
    /// Plain reason when the send succeeded but the follow-up archive failed.
    public var archiveError: String? = nil
    public enum Phase: Equatable, Sendable { case waiting, sending, sent, failed(String), uncertain }
}

/// Who a reply goes to and what it quotes, read from the stored header (the runtime) or made up from the item.
public struct ReplyContext: Sendable, Equatable {
    public var reply: (to: [String], cc: [String])
    public var replyAll: (to: [String], cc: [String])
    public var subject: String
    public var quote: String
    /// Send-capable account/address choices available for the From menu.
    public var fromOptions: [ReplyFromOption]
    /// Default sending account/address for this message (receiving account, or its Settings "Reply from" default).
    public var defaultFrom: ReplyFromOption?

    public init(reply: (to: [String], cc: [String]), replyAll: (to: [String], cc: [String]), subject: String, quote: String,
                fromOptions: [ReplyFromOption] = [], defaultFrom: ReplyFromOption? = nil) {
        self.reply = reply; self.replyAll = replyAll; self.subject = subject; self.quote = quote
        self.fromOptions = fromOptions; self.defaultFrom = defaultFrom
    }

    public static func == (a: ReplyContext, b: ReplyContext) -> Bool {
        a.reply.to == b.reply.to && a.reply.cc == b.reply.cc && a.replyAll.to == b.replyAll.to && a.replyAll.cc == b.replyAll.cc
            && a.subject == b.subject && a.quote == b.quote && a.fromOptions == b.fromOptions && a.defaultFrom == b.defaultFrom
    }

    public var canReplyAll: Bool { replyAll.to.count + replyAll.cc.count > reply.to.count + reply.cc.count }

    /// Without a stored header (fixtures, previews): the sender and the snippet.
    public static func fallback(_ item: MailItem) -> ReplyContext {
        let who = [item.addr.isEmpty ? item.from : item.addr]
        return ReplyContext(reply: (who, []), replyAll: (who, []), subject: ReplyBuilder.replySubject(item.subject), quote: item.snippet)
    }
}

/// The reply being written, kept on this Mac (never on the server) so closing the reader does not lose it.
public protocol ReplyAutosave: AnyObject {
    func load(_ itemID: Int64) -> ReplyAutosaveEntry?
    func save(_ entry: ReplyAutosaveEntry, for itemID: Int64)
    func clear(_ itemID: Int64)
    func allEntries() -> [(itemID: Int64, entry: ReplyAutosaveEntry)]
}

public extension ReplyAutosave {
    func allEntries() -> [(itemID: Int64, entry: ReplyAutosaveEntry)] { [] }
}

public struct ReplyAutosaveEntry: Codable, Equatable, Sendable {
    public var text: String
    public var to: [String]
    public var cc: [String]
    public var bcc: [String]
    public var subject: String
    public var mode: ReplyCompose.Mode
    /// The compose session, so an uncertain send stays blocked after a restart. Older entries have none.
    public var session: String?
    /// Per-reply From selection, kept on this Mac while writing. Older entries have none.
    public var fromAccountID: String?
    public var fromAddress: String?
    /// When this draft was last edited (optional for backward compatibility with older saved entries).
    public var updatedAt: Date?

    public init(text: String, to: [String], cc: [String], bcc: [String], subject: String, mode: ReplyCompose.Mode, session: String? = nil,
                fromAccountID: String? = nil, fromAddress: String? = nil, updatedAt: Date? = Date()) {
        self.text = text; self.to = to; self.cc = cc; self.bcc = bcc; self.subject = subject; self.mode = mode; self.session = session
        self.fromAccountID = fromAccountID; self.fromAddress = fromAddress; self.updatedAt = updatedAt
    }
}

/// In memory: previews and tests.
public final class MemoryReplyAutosave: ReplyAutosave {
    public private(set) var entries: [Int64: ReplyAutosaveEntry] = [:]
    public init() {}
    public func load(_ itemID: Int64) -> ReplyAutosaveEntry? { entries[itemID] }
    public func save(_ entry: ReplyAutosaveEntry, for itemID: Int64) { entries[itemID] = entry }
    public func clear(_ itemID: Int64) { entries[itemID] = nil }
    public func allEntries() -> [(itemID: Int64, entry: ReplyAutosaveEntry)] {
        entries.map { ($0.key, $0.value) }
    }
}

/// In this Mac's preferences, under one key, at most 20 replies.
public final class DefaultsReplyAutosave: ReplyAutosave {
    let defaults: UserDefaults
    static let key = "counterphase.replyAutosave.v1"
    /// The key before the rename; read when the new one is absent, removed at the first save.
    static let legacyKey = "antiphase.replyAutosave.v1"
    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }
    private var all: [String: ReplyAutosaveEntry] {
        get {
            (defaults.data(forKey: Self.key) ?? defaults.data(forKey: Self.legacyKey))
                .flatMap { try? JSONDecoder().decode([String: ReplyAutosaveEntry].self, from: $0) } ?? [:]
        }
        set {
            defaults.set(try? JSONEncoder().encode(newValue), forKey: Self.key)
            defaults.removeObject(forKey: Self.legacyKey)
        }
    }
    public func load(_ itemID: Int64) -> ReplyAutosaveEntry? { all[String(itemID)] }
    public func save(_ entry: ReplyAutosaveEntry, for itemID: Int64) {
        var a = all
        a[String(itemID)] = entry
        if a.count > 20, let drop = a.keys.sorted().first { a[drop] = nil }
        all = a
    }
    public func clear(_ itemID: Int64) { var a = all; a[String(itemID)] = nil; all = a }
    public func allEntries() -> [(itemID: Int64, entry: ReplyAutosaveEntry)] {
        all.compactMap { k, v in Int64(k).map { ($0, v) } }
    }
}

@MainActor @Observable
public final class MailViewModel {
    public private(set) var items: [MailItem]
    public private(set) var rows: [MailRow] = []
    /// Ids of mail currently shown in the Worth reading section, matching `MailFeed.build`.
    public private(set) var shownReading: Set<Int64> = []
    public private(set) var expanded: Set<String> = []
    public private(set) var selectedID: String? {
        didSet { if peekID != selectedID { peekID = nil } }       // moving the selection folds a peeked row back
    }
    public private(set) var openID: Int64? {
        didSet { if openID != oldValue { newsletterDwell() } }
    }
    /// The Mail tab as drawn (MailSplitView.swift): two panes, list and reader, or one column on a narrow window. Set
    /// from the tab's width only, never from selection; `.single` while the tab is not on screen.
    public internal(set) var layout: MailLayout = .single
    /// Waiting for 1–4 after L (or a click in the chooser above the status bar).
    public private(set) var choosingLater = false
    /// The mail Later acts on, fixed when it was asked (so a click elsewhere cannot change it).
    public private(set) var laterTarget: MailItem?
    /// Pick… (5): the day-and-time picker is open over the chooser; the keys are the picker's.
    public var pickingLater = false
    /// The real time for Later's choices; `clock` is only refreshed on reload, so "this evening" from it can be past.
    /// Nil (fixtures, tests): `clock.now`.
    @ObservationIgnored public var laterNow: (() -> Date)?
    /// The status bar line.
    public var status = ""
    /// Shared Ask ("Ask about your mail"): single field, single plain answer over mail only.
    public let ask = AskModel(scope: .mail)
    /// The one bar at the top of Mail: typing searches, ↩ asks (Ask/OmnibarPages.swift).
    @ObservationIgnored public private(set) lazy var omni = makeOmni()
    /// ⌘R and the ↻ beside search: mail now (3 December 2026). Nil in the fixture shell.
    @ObservationIgnored public var syncNow: (@MainActor () -> Void)?
    /// A sync runs: the ↻ spins.
    public var syncing = false
    /// When mail last synced and when it is checked next, from the runtime.
    public var schedule = RefreshSchedule()
    /// Settings → Mail → "Show mail in Counterphase's lists for" (days): older read or unimportant mail leaves the
    /// lists (`MailRetention`); nil shows everything (tests, previews). The mailbox is never touched.
    public var listDays: Int? { didSet { if listDays != oldValue { render() } } }
    /// A mail account is connected. Without one, Matters now says so and offers Settings → Accounts (beta test, 5
    /// December 2026). True in previews and tests unless set.
    public var hasAccount = true { didSet { if hasAccount != oldValue { render() } } }
    /// Where Mail's calmness and organisation are remembered (Settings shares `.standard`); tests pass their own.
    @ObservationIgnored public var modeDefaults: UserDefaults = .standard { didSet { reloadListModes() } }
    /// Calm / Balanced / Show more: how much each section shows before folding (the header's menu and Settings).
    public private(set) var calmness: FeedCalmness = FeedCalmness.currentMail
    /// Important & recent, By topic or By sender (the header's menu).
    public private(set) var organization: MailOrganizationMode = MailOrganizationMode.load(forKey: MailOrganizationMode.mailKey)

    public func setCalmness(_ value: FeedCalmness) {
        FeedCalmness.save(value, forKey: FeedCalmness.mailKey, defaults: modeDefaults)
        reloadListModes()
    }

    public func setOrganization(_ value: MailOrganizationMode) {
        MailOrganizationMode.save(value, forKey: MailOrganizationMode.mailKey, defaults: modeDefaults)
        reloadListModes()
    }

    /// Takes up the stored calmness and organisation (Settings may have changed them); re-lays the list only on a change.
    public func reloadListModes() {
        let calm = FeedCalmness.load(forKey: FeedCalmness.mailKey, defaults: modeDefaults)
        let org = MailOrganizationMode.load(forKey: MailOrganizationMode.mailKey, defaults: modeDefaults)
        guard calm != calmness || org != organization else { return }
        calmness = calm
        organization = org
        settle(keeping: selectedID)
        keepReaderFilled()
    }
    /// Configured mail accounts for discreet row badges, the reader address, and the account filter.
    public private(set) var accounts = MailAccountDirectory()
    /// Active account filter (a configured account id, or nil for All accounts). Resets to nil when an account is
    /// removed or when only one account remains.
    public private(set) var accountFilter: String?
    @ObservationIgnored private var accountFilterRestored = false

    /// Restores a window's saved account filter once per window lifecycle (ignored after any explicit change or
    /// account removal).
    public func restoreAccountFilter(_ storedID: String) {
        guard !accountFilterRestored else { return }
        accountFilterRestored = true
        guard !storedID.isEmpty, accounts.showsBadges, accounts.contains(accountID: storedID) else { return }
        setAccountFilter(storedID)
    }

    /// Updates the configured accounts map once per account change. Resets any active filter when an account is
    /// removed or when fewer than two accounts remain.
    public func setAccounts(_ directory: MailAccountDirectory) {
        guard accounts != directory else { return }
        let previousIDs = Set(accounts.accounts.map(\.id))
        let nextIDs = Set(directory.accounts.map(\.id))
        let removed = !previousIDs.subtracting(nextIDs).isEmpty
        accounts = directory
        if removed { accountFilterRestored = true }
        if let selected = accountFilter, !directory.showsBadges || !directory.contains(accountID: selected) || removed {
            accountFilter = nil
            settle(keeping: selectedID)
            keepReaderFilled()
            if let searchText { setSearch(searchText) }
        }
    }

    /// Filters the Mail list to one configured account, or nil for All accounts.
    public func setAccountFilter(_ accountID: String?) {
        accountFilterRestored = true
        let next: String? = accountID.flatMap { id in
            accounts.showsBadges ? accounts.info(for: id)?.id : nil
        }
        guard accountFilter != next else { return }
        accountFilter = next
        settle(keeping: selectedID)
        if layout == .split, compose == nil, let currentOpen = openItem, let next,
           !MailAccountDirectory.matches(currentOpen.account, filterID: next) {
            if let replacement = selectedRow?.item ?? rows.first(where: { $0.item != nil && $0.isSelectable })?.item {
                open(replacement)
            } else {
                closeReader()
            }
        } else {
            keepReaderFilled()
        }
        if let searchText { setSearch(searchText) }
    }
    /// Opens Settings → Accounts from the empty Mail list. Nil in the fixture shell.
    @ObservationIgnored public var openAccounts: (@MainActor () -> Void)?
    /// Personal agents that email (ChatGPT dots, Claude Duet…; MailAssistants.swift): their senders' mail is left out of
    /// the lists and the "N new" pill, unless the owner shows it in Mail too. It stays in `items`, so Open and Reply from
    /// Agents use this reader; the mailbox is never touched.
    public var hiddenSenders: Set<String> = [] { didSet { if hiddenSenders != oldValue { takeArrivals(render: false); render() } } }

    /// Agent updates that came by email (AgentMailUpdates.swift): filed under Agents and archived, never listed, never
    /// an arrival, never counted in Held back or its cue.
    public var hiddenIDs: Set<Int64> = [] { didSet { if hiddenIDs != oldValue { takeArrivals(render: false); render() } } }

    /// Per-message attribution (RuntimeAttribution.swift, 7 December 2026): an agent's mail on an account shared with it
    /// is listed under the agent, never here, in Held back, its cue or the arrivals. Shared threads stay.
    public var attributions: [Int64: Attribution] = [:] {
        didSet {
            guard attributions != oldValue else { return }
            agentMailIDs = Set(attributions.filter { $0.value.hidden }.map(\.key))
            takeArrivals(render: false); render()
        }
    }
    /// The Sent section under Earlier (MailFeed.sentGroup): recent mail you sent, an agent's left out. The runtime.
    public var sentItems: [MailItem] = [] { didSet { if sentItems != oldValue { render() } } }
    /// The ids `attributions` keeps out of the lists.
    public private(set) var agentMailIDs: Set<Int64> = []
    /// `items` without an agent's mail: what Ask and AI prompts may read.
    public var ownerItems: [MailItem] { agentMailIDs.isEmpty ? items : items.filter { !agentMailIDs.contains($0.id) } }
    /// Agent id → its name, for chips and menus.
    public var agentNames: [String: String] = [:]
    /// Agent only accounts → the agent they are meant for: their plain mail carries "On <agent>'s account" (from the
    /// account, not a stored row per message) and stays no higher than Held back.
    public var agentOnlyAccounts: [String: String] = [:]
    /// "This is Muse's" / "This is mine" (agent nil), for the whole thread; `always` for its sender too. The runtime.
    @ObservationIgnored public var correctAttribution: (@MainActor (MailItem, String?, Bool) -> Void)?
    /// The agents an account carries mail for (Settings → Accounts → Folders & use).
    @ObservationIgnored public var agentsForAccount: @MainActor (String) -> [AttributionAgent] = { _ in [] }

    /// The agent's name, or its id.
    public func agentName(_ id: String) -> String { agentNames[id] ?? id.capitalized }

    /// Listed in Mail: not from a personal agent kept under Agents, and not an agent's update filed there.
    func listable(_ item: MailItem) -> Bool {
        if !hiddenIDs.isEmpty, hiddenIDs.contains(item.id) { return false }
        if !agentMailIDs.isEmpty, agentMailIDs.contains(item.id) { return false }
        return hiddenSenders.isEmpty || !hiddenSenders.contains(MailAssistants.address(item.addr))
    }

    /// Something is kept out of the lists.
    var hidesAny: Bool { !hiddenSenders.isEmpty || !hiddenIDs.isEmpty || !agentMailIDs.isEmpty }

    /// The clock `listDays` counts from (the runtime's).
    @ObservationIgnored public var listClock: @Sendable () -> Date = { Date() }

    /// The status bar: what just happened, else "Updated 2 min ago · next in 13 min" once the runtime has said.
    public func statusLine(now: Date) -> String {
        guard schedule.isKnown || syncing else { return status }
        let line = schedule.line(now: now, running: syncing ? "Checking mail…" : nil)
        return status.isEmpty ? line : status
    }
    /// A reply box opens: the shell closes an open hand-over composer, so one box shows at a time.
    @ObservationIgnored public var replyStarted: (@MainActor () -> Void)?
    /// The reply being written in the reader, if any. Every change is kept on this Mac until saved or discarded.
    public var compose: ReplyCompose? {
        didSet { autosaveCompose() }
    }
    /// Who a reply goes to and what it quotes; the runtime reads the stored header.
    @ObservationIgnored public var replyContext: @MainActor (MailItem) -> ReplyContext? = { _ in nil }
    /// The mail's stored plain text, for Forward (the runtime reads the body table). Nil falls back to the snippet.
    @ObservationIgnored public var forwardText: @MainActor (MailItem) -> String? = { _ in nil }
    /// Who the open mail was sent to, from its stored header ("me" for the owner's own addresses).
    @ObservationIgnored public var recipients: @MainActor (MailItem) -> MailRecipients? = { _ in nil }
    @ObservationIgnored public var replyAutosave: any ReplyAutosave = MemoryReplyAutosave()
    /// Added once below the reply when set ("-- " and the text), as Mail does. Settings → Mail → How you write.
    @ObservationIgnored public var signature = ""
    /// Reply drafting: one call on the summaries model for an instruction (Other…) or ⌘J. Nil: no model is set up.
    @ObservationIgnored public var draftReply: (@MainActor (MailItem, ReplyDraftAsk) async -> DraftResult)?
    /// The prompt and model version, part of the proposal cache key.
    @ObservationIgnored public var draftVersion = ""
    /// Tidies an email dictation with the assistant model (Settings → AI & Usage → Voice dictation → Polish dictated
    /// emails). Nil when no assistant model is set up; the microphone then keeps the on-device clean-up only.
    @ObservationIgnored public var polishDictation: (@MainActor (String) async -> String?)?
    /// The greeting and closing (Settings → Mail → How you write), applied here, never by the model. One the reader
    /// set (anything other than the default) wins over the learned one (`ReplyStyle.frame`).
    @ObservationIgnored public var frame = ReplyFrame()
    /// What Counterphase learnt about how the reader writes, for a reply to this mail: the card in the mail's
    /// language, a note about the person, past replies to them, the learned greeting and closing. Nil: nothing learned.
    @ObservationIgnored public var replyStyle: @MainActor (MailItem) -> ReplyStyleHint? = { _ in nil }
    /// The reader's written reply instructions (Settings → Mail → How you write); part of the proposal cache key.
    @ObservationIgnored public var replyInstructions = ""
    /// A reply left this Mac (confirmed sent): the runtime keeps it as a sample of how the reader writes.
    @ObservationIgnored public var onReplySent: @MainActor (MailItem, ReplyCompose) -> Void = { _, _ in }
    /// Track (W): follow-up tracking, shared with the Brief and Agenda (FollowUp/FollowUpCenter.swift). Nil: not offered.
    @ObservationIgnored public weak var followUps: FollowUpCenter?
    /// A reply or new mail left with "If no reply, track (+2d)" on: the runtime writes the tracker (after the undo pause).
    @ObservationIgnored public var onTrackedSend: @MainActor (_ item: MailItem?, _ account: String, _ subject: String, _ to: [String],
                                                              _ mid: String?) -> Void = { _, _, _, _, _ in }
    /// Settings → Mail → Undo send: the pause before a send leaves this Mac.
    public var undoSendSeconds = UndoSendDelay.defaultSeconds
    /// Settings → Mail → Checkmark: what a row's checkmark does.
    public var checkmark: MailCheckmark = .archive
    /// Settings → Mail → How you write: compose body font and size.
    public var composeFont: ComposeFontChoice = .system
    public var composeFontSize: Int = ComposeFontSize.defaultSize
    /// Settings → Mail: ask before archiving a whole Held back section with E.
    public var confirmBulkArchive: Bool = true
    /// Quick-pick recipients (saved email agents, favourite people, Mac Contacts, and recent mail correspondents).
    public var quickRecipients: [QuickRecipient] = []
    /// Whether macOS Contacts access has already been granted (for showing the one-click "Use Mac Contacts…" menu item).
    public var contactsAuthorized: Bool = false
    /// Requests macOS Contacts access (iCloud, Gmail, Outlook contacts synced to this Mac) and refreshes `quickRecipients`.
    @ObservationIgnored public var requestContactsAccess: (@MainActor () async -> Void)?
    /// Refreshes `quickRecipients` on demand (e.g. when opening Reply or New Mail).
    @ObservationIgnored public var refreshQuickRecipients: (@MainActor () -> Void)?
    /// Send-capable account/address choices for composing a new message from scratch.
    @ObservationIgnored public var availableFromOptions: @MainActor () -> [ReplyFromOption] = { [] }
    /// Local autosave for in-progress New Messages so nothing is lost on crash or quit.
    @ObservationIgnored public var newMailDrafts: any NewMailDraftStore = MemoryNewMailDraftStore()
    /// True while Mail → Drafts is selected in the list pane.
    public var showingDrafts: Bool = false
    /// Multi-selected mail item IDs (⌘-click / ⇧-click) for bulk triage.
    public var multiSelectedIDs: Set<Int64> = []
    /// Bumped whenever local reply or new-message drafts change so the Drafts badge/list refreshes.
    public var draftsRevision: Int = 0
    /// Brand-new message composer sheet state (nil when closed).
    public var newCompose: NewMailCompose? {
        didSet { persistNewComposeDraft(newCompose) }
    }
    /// Recorded forwards keyed by original mail item ID (persisted locally so the list row and reader show them).
    public var forwardedRecords: [Int64: [MailForwardRecord]] = MailForwardStore.load()
    @ObservationIgnored var newSendTask: Task<Void, Never>?
    /// The real time, for the undo countdown (`clock.now` is the feed's fixed reference).
    @ObservationIgnored public var wallClock: @Sendable () -> Date = { Date() }
    /// Waits out the undo pause; tests replace it.
    @ObservationIgnored public var undoPause: @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    /// A send waiting out its pause, being sent, or just finished: the "Sending… Undo" toast.
    public private(set) var pendingSend: PendingSend?
    @ObservationIgnored private var sendTask: Task<Void, Never>?
    /// The mail the last send was started on: Undo and Show still find it when it is beyond the list (archived, a
    /// search result) and the reader has closed.
    @ObservationIgnored private var sendingItem: MailItem?
    /// Proposals made this session, by what they depend on (`ReplyCacheKey`).
    @ObservationIgnored private var proposals: [ReplyCacheKey: String] = [:]

    // MARK: Conversations and attachments

    /// Per mail, its conversation (Message-ID references); the runtime reads it from the store.
    public var conversations: [Int64: String] = [:]
    /// Per mail, every mail in its conversation or run of updates (newest first), for the reader.
    public private(set) var threads: [Int64: [MailItem]] = [:]
    /// Most recently loaded reader conversation, including Sent and archived turns.
    private var readerConversation: (id: Int64, items: [MailItem]?)?
    @ObservationIgnored var loadStoredConversation: @Sendable (Int64) async -> [MailItem]? = { _ in nil }
    private(set) var conversationRevision = 0

    func invalidateReaderConversation() { conversationRevision += 1 }

    func refreshReaderConversation(itemID: Int64, revision: Int) async {
        let items = await loadStoredConversation(itemID)
        guard !Task.isCancelled, revision == conversationRevision else { return }
        readerConversation = (itemID, items)
    }
    /// Replies sent (or waiting out their undo pause) from here, so the owner's reply shows immediately in the
    /// conversation before any reload or sync, and vanishes cleanly if undone or failed.
    private struct LocalSentReply: Equatable, Sendable {
        var session: String
        var item: MailItem
        var fullText: String
    }
    private var localSentReplies: [Int64: [LocalSentReply]] = [:]
    @ObservationIgnored private var nextLocalSentID: Int64 = -1
    /// Settings → Mail → Archive after I reply (opt-in; off by default).
    public var archiveAfterReply = false
    /// The message's attachments, read from the stored raw message only.
    @ObservationIgnored public var attachments: @MainActor (MailItem) -> [MailAttachment] = { item in
        item.files.enumerated().map { MailAttachment(index: $0.offset, name: $0.element, type: "", size: 0, complete: false) }
    }
    /// One attachment's bytes (nil when it was not kept).
    @ObservationIgnored public var attachmentData: @MainActor (MailItem, MailAttachment) -> Data? = { _, _ in nil }
    /// The .ics text of a message's invitation, if any.
    @ObservationIgnored public var invitation: @MainActor (MailItem) -> CalendarInvite? = { _ in nil }
    /// The stored plain text of a message, for older mail in a conversation.
    @ObservationIgnored public var messageText: @MainActor (MailItem) -> String? = { _ in nil }
    /// The owner's names and addresses: the greeting never names them.
    @ObservationIgnored public var owner = OwnerIdentity.unknown
    /// The reply editor has the keyboard: Mail's single-letter keys must not act.
    public var editorFocused = false
    public var clock: MailClock

    /// Sanitised HTML per message, when the body has been fetched. Fixtures supply synthetic markup.
    public var body: @MainActor (MailItem) -> String?
    /// Remote pictures hidden in this message's body (Settings → Mail → Remote images → Ask first); 0 shows no line.
    @ObservationIgnored public var imagesHidden: @MainActor (MailItem) -> Int = { _ in 0 }
    /// Loads them now; `true` also loads them for this sender from now on. Nil: the reader offers nothing.
    @ObservationIgnored public var loadImages: (@MainActor (MailItem, Bool) -> Void)?
    /// The owner has not yet chosen whether pictures load (Settings → Mail → Remote images): the reader asks once.
    @ObservationIgnored public var imagesUnchosen: @MainActor () -> Bool = { false }
    /// Their answer from the reader.
    @ObservationIgnored public var chooseImages: (@MainActor (MailItem, RemoteImageMode) -> Void)?
    /// Told when a mail opens in the reader (the runtime records an `open` event and fetches the text). Local only:
    /// opening never marks a mail read in the mailbox.
    @ObservationIgnored public var onOpen: @MainActor (MailItem) -> Void = { _ in }
    /// Newsletters in Mail teach Feeds (4 December 2026): told once per mail and act (opened, read, read deeply, saved
    /// to the Reading list, archived unopened) for a mail in the newsletter category. The runtime turns it into a
    /// half-weight Feeds signal that keeps only the sender's name or domain. Nil: nothing is noted.
    @ObservationIgnored public var newsletterSignal: (@MainActor (MailItem, FeedSignalKind) -> Void)?
    /// Acts already told this session ("read:42"), so a back-and-forth counts once.
    @ObservationIgnored private var newsletterNoted: Set<String> = []
    /// Mails opened in the reader this session (an archive after that is not "unopened").
    @ObservationIgnored private var openedHere: Set<Int64> = []
    func isOpenedHere(_ id: Int64) -> Bool { openedHere.contains(id) }
    func clearFrozen(_ id: Int64) { frozen[id] = nil }
    /// The newsletter in the reader and its reading time.
    @ObservationIgnored private var newsletterVisit: (item: MailItem, clock: ReadingClock)?
    /// The reader is on screen in the key window (MailReaderView reports it); true until told otherwise.
    @ObservationIgnored private(set) var readerActive = true
    /// R2-D: a card's right-click "Re-run with…" (Compare in Settings → Models). Nil hides it.
    @ObservationIgnored public var rerun: (@MainActor (MailItem) -> Void)?

    // MARK: R2-A state: search, quick feedback, why here

    /// The search text while searching; nil shows the feed.
    public private(set) var searchText: String?
    public private(set) var searchResults: [MailItem] = []
    /// Stored mail beyond the list among the results: id → its badge ("Archived", "Sent", a folder, "Inbox").
    public private(set) var searchPlaces: [Int64: String] = [:]
    /// More matched than `MailSearch.cap`.
    public private(set) var searchCapped = false
    /// The pause after a keystroke before the store is searched (the list's own matches are instant without an index).
    @ObservationIgnored public var searchDebounce: Duration = .milliseconds(150)
    /// A search result beyond the list, open in the reader: it is not in `items`, so the reader finds it here.
    @ObservationIgnored private var outsideOpen: MailItem?
    /// Bumped to ask the view to focus the search field (⌘F, /).
    public private(set) var searchFocusRequest = 0
    /// The search field has the keyboard: Mail's single-letter keys must not act.
    public var searchFocused = false
    /// The store's full-text index; nil searches the items in memory only (fixtures).
    @ObservationIgnored public var searchIndex: (any MailSearchIndex)?
    @ObservationIgnored private var searchTask: Task<Void, Never>?

    /// The scope chips after `+` or `-`, until a scope is chosen or 4 s pass.
    public private(set) var feedbackPrompt: FeedbackPrompt?
    @ObservationIgnored public var feedbackSink: any MailFeedbackSink = PreviewMailFeedback()
    /// What you've taught: More, Less and Never become rules with the bar (Taught/FeedbackCenter.swift). The shell sets
    /// it; without it (single-view fixtures) the older thumbs path stands.
    @ObservationIgnored public var taught: FeedbackCenter?
    /// Stored List-Unsubscribe header info per mail id (set by the runtime).
    @ObservationIgnored public var unsubscribeInfo: (@Sendable (Int64) -> (url: String, oneClick: Bool))?
    /// Sends an RFC 8058 one-click unsubscribe POST (`List-Unsubscribe=One-Click`). Overridden in tests.
    @ObservationIgnored public var sendOneClickUnsubscribe: @Sendable (URL) async -> Bool = { url in
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("List-Unsubscribe=One-Click".utf8)
        req.timeoutInterval = 12
        guard let (_, resp) = try? await URLSession.shared.data(for: req),
              let http = resp as? HTTPURLResponse else { return false }
        return (200..<400).contains(http.statusCode)
    }
    /// Called after feedback changed the store, so the feed is rebuilt.
    @ObservationIgnored public var onFeedback: @MainActor () async -> Void = {}
    @ObservationIgnored public var feedbackChipSeconds: Double = 4
    @ObservationIgnored private var feedbackHistory: [FeedbackReceipt] = []
    @ObservationIgnored private var feedbackChain: Task<Void, Never>?
    @ObservationIgnored private var feedbackTimer: Task<Void, Never>?

    /// The mail whose Why here popover is open, and its signals.
    public private(set) var whyItemID: Int64?
    public private(set) var whySignals: [String] = []
    /// Why here shows from the reader (the open mail), not its row.
    public private(set) var whyInReader = false
    /// The pipeline's stored reasons for a mail (the runtime reads them from the decision).
    @ObservationIgnored public var reasons: @MainActor (MailItem) async -> [String] = { _ in [] }

    // MARK: R2-B smart actions
    /// Per mail: the chip, the trust line and the smart actions (`MailInsights`). Mail without extras is absent.
    public var insights: [Int64: MailInsight] = [:]
    /// The mail whose `…` overflow is showing (key `.`).
    public var overflowID: Int64?
    /// The compact row opened in place (Space, or its chevron): it shows as a card with the full summary until Space,
    /// Esc or a new selection folds it back. One row at a time; the feed never changes tab or page for it.
    public private(set) var peekID: String?
    /// Mail a model is summarising now (the runtime keeps this); their rows show the working dots, not a blank.
    public var summarising: Set<Int64> = []
    /// Mail whose body arrived with no text to summarise (only pictures, or text that could not be read): the reader
    /// says so instead of "Summarising…", and no summary is asked for until it is opened again (the runtime keeps it).
    public var textless: Set<Int64> = []
    public static let textlessLine = "No text to summarise"
    /// Set while the on-device assistant is not ready yet (the built-in model downloading, Apple Intelligence off):
    /// the reader shows "Preparing on-device model…" where a summary will go.
    public var assistantPreparing = false
    /// Why mail without a summary will not get one now (no assistant model chosen, the route cannot start, the last
    /// request failed), in plain words; nil while one can still arrive. The runtime keeps it; the reader shows it
    /// instead of "Summarising…" with its working dots.
    public var summaryNote: String?
    /// While `assistantPreparing`: the on-device model is on its way by itself (the built-in model is downloading,
    /// or Apple is preparing its own). False when someone has to act first: "Download later", a paused or failed
    /// download, Apple Intelligence switched off. The app reads the shared on-device state; elsewhere it is true.
    @ObservationIgnored public var onDeviceComing: @MainActor () -> Bool = { true }
    /// The mail and text being translated on this Mac (Apple's Translation sheet in the reader).
    public private(set) var translation: (id: Int64, text: String)?
    /// Opens focus reading mode (R2-C). Until R2-C lands it opens the reader.
    @ObservationIgnored public var openFocusReader: @MainActor (Int64) -> Void = { _ in }
    /// Reading list: Read later (Q). The shell sets it; the mail stays where it is.
    @ObservationIgnored public var saveForLater: (@MainActor (MailItem) -> Void)?
    /// Runs a smart action (the runtime's `SmartActionRunner`); nothing without a runtime.
    @ObservationIgnored public var runSmart: @MainActor (SmartAction, MailItem) -> Void = { _, _ in }

    @ObservationIgnored let actions: any MailActions
    @ObservationIgnored private var frozen: [Int64: Tier] = [:]
    /// The items as the store last gave them; `items` is this with the optimistic changes laid over.
    @ObservationIgnored private var base: [MailItem]
    /// Changes shown before the mailbox confirmed them (archive, pin, read, later, a sent reply), shared with the
    /// Brief. An action's change is cleared when it finishes; on failure the mail is back as the store has it.
    @ObservationIgnored public let overlay = MailOverlay()
    /// Lane moves laid over for rules taught on a mail (MailTaughtMoves.swift), until the store's rebuild or Undo.
    @ObservationIgnored var taughtLanes: [TaughtLanes] = []
    @ObservationIgnored var taughtGeneration = 0
    /// The last action task, so tests can wait for it.
    @ObservationIgnored public internal(set) var pending: Task<Void, Never>?
    /// Mailbox changes run one after another (the writer takes one at a time). Only those join this chain: a draft,
    /// a search or a send's undo pause never holds up an archive (C2, 3 December 2026); a send's SMTP exchange does.
    @ObservationIgnored var actionChain: Task<Void, Never>?
    /// Number of queued or in-flight mailbox writes (archive, bulk archive, delete, flags, send). Checked on app quit
    /// so macOS waits for pending archives to reach the server instead of dropping them mid-batch.
    @ObservationIgnored private var pendingMailWriteCount = 0

    /// True while one or more mailbox writes are queued or running on `actionChain`.
    public var hasPendingMailWrites: Bool { pendingMailWriteCount > 0 }

    /// Awaits all currently queued mailbox writes (looping if more are appended while waiting).
    public func waitForMailWrites() async {
        while let current = actionChain {
            await current.value
            if pendingMailWriteCount == 0, actionChain == current { break }
        }
    }

    /// Runs `body` after the mailbox changes already queued; `pending` follows it for tests.
    @discardableResult
    func chained(_ body: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let previous = actionChain
        pendingMailWriteCount += 1
        let task = Task { @MainActor [weak self] in
            defer { self?.pendingMailWriteCount = max(0, (self?.pendingMailWriteCount ?? 1) - 1) }
            await previous?.value
            await body()
        }
        actionChain = task
        pending = task
        return task
    }

    // MARK: Held back: Archive all and Hide (HeldBulk.swift)

    /// Archive all waiting for its confirmation: the group and the ids fixed when it was asked.
    public internal(set) var bulkConfirm: HeldBulkRequest?
    /// The toast for Archive all and Hide: progress, the result, Undo.
    public internal(set) var bulkNotice: HeldBulkNotice?
    /// What Z (or the toast's Undo) takes back while the last change was a batch.
    @ObservationIgnored var lastBulk: HeldBulkUndo?
    @ObservationIgnored var bulkNoticeTimer: Task<Void, Never>?
    /// How long a finished batch's toast stays (tests shorten it).
    @ObservationIgnored public var bulkNoticeSeconds: Double = 10

    // MARK: Live mail: arrivals (MailArrivals.swift)

    /// New rows waiting for their first decision or behind the "N new" pill.
    public private(set) var arrivals = MailArrivals()
    /// Ids the classifier has not decided yet (set by the runtime around sorting).
    public var awaitingTriage: Set<Int64> = [] {
        didSet { if awaitingTriage != oldValue, !arrivals.hidden.isEmpty { takeArrivals() } }
    }
    /// The list is scrolled to its top (the view reports it).
    @ObservationIgnored public var listAtTop = true
    /// The window is active (the view reports it).
    @ObservationIgnored public var windowActive = true
    /// Bumped when the list should scroll to the top (the pill was clicked).
    public private(set) var scrollToTopRequest = 0
    /// The open mail left the inbox from elsewhere (another device, a rule): the reader keeps it with a note.
    public private(set) var departed: MailItem?
    /// The in-app browser over the reader's message: a link clicked in the open mail, or its full article (MailLinks.swift).
    public var webPage: ReaderWebPage?
    /// Settings → Reading → Open links in. Replaced in tests.
    @ObservationIgnored public var linkOpening: @MainActor () -> LinkOpening = { ReaderLinkSetting.current() }
    /// The default browser, through the allow-list. Replaced in tests, which never open one.
    @ObservationIgnored public var openExternally: @MainActor (URL) -> Bool = { SafeOpen.open($0) }
    /// Puts a link on the pasteboard. Replaced in tests.
    @ObservationIgnored public var copyText: @MainActor (String) -> Void = { MailViewModel.pasteboard($0) }
    /// Shows a mail in the reader from anywhere (the shell switches to Mail first); `open` when unset.
    @ObservationIgnored public var showReader: (@MainActor (MailItem) -> Void)?
    /// The full-article finding per mail, with the length of the body it was read from.
    @ObservationIgnored var fullArticles: [Int64: (body: Int, link: FullArticleLink?)] = [:]
    @ObservationIgnored private var holdTimer: Task<Void, Never>?
    /// Held back since you last looked (Mail/HeldCue.swift): the count the Mail cue and the Brief line share.
    public let heldCue = HeldCueModel()

    public init(items: [MailItem], actions: any MailActions, clock: MailClock = MailClock(),
                body: @escaping @MainActor (MailItem) -> String? = { _ in nil }, storeLoaded: Bool = true) {
        self.items = items
        base = items
        self.storeLoaded = storeLoaded
        self.actions = actions
        self.clock = clock
        self.body = body
        arrivals.receive(items, awaiting: [], now: Date(), inPlace: true)      // what is there at the start is known
        settle(keeping: nil)
        overlay.observe { [weak self] in self?.render() }
        openFocusReader = { [weak self] id in
            guard let self, let item = self.items.first(where: { $0.id == id }) else { return }
            self.open(item)
        }
    }

    /// Runs a smart action from a pill, the overflow or a key.
    public func smart(_ action: SmartAction, on item: MailItem) {
        overflowID = nil
        runSmart(action, item)
    }

    /// The `.` key: shows or hides the overflow of the current mail.
    public func toggleOverflow() {
        guard let item = current else { return }
        overflowID = overflowID == item.id ? nil : item.id
    }

    /// Opens the reader on the mail and shows Apple's on-device translation of its text.
    public func beginTranslation(of item: MailItem, text: String) {
        open(item)
        translation = (item.id, String(text.prefix(8000)))
    }

    public func endTranslation() { translation = nil }

    // MARK: Derived

    public var openItem: MailItem? {
        openID.flatMap { id in
            items.first { $0.id == id } ?? (departed?.id == id ? departed : nil) ?? (outsideOpen?.id == id ? outsideOpen : nil)
        }
    }
    /// The reader's note when the open mail was archived or moved elsewhere.
    public var departedNote: String? { departed != nil && departed?.id == openID ? "Archived on another device" : nil }
    public var isReading: Bool { openID != nil }
    public var selectedRow: MailRow? { rows.first { $0.id == selectedID } }

    /// The mail the keys act on: the open message, else the selected row's.
    public var current: MailItem? { openItem ?? selectedRow?.item }

    /// The items as the store gave them, without the optimistic changes (the Brief lays the same changes over them).
    public var storeItems: [MailItem] { base }

    /// Single source of truth for whether `item` sits under Held back on screen, matching `MailFeed.build` exactly:
    /// snoozed mail is never held, shown Worth reading rows are not held, and `frozen` keeps an open mail's tier.
    public func isHeld(_ item: MailItem) -> Bool {
        guard item.later == nil else { return false }
        let effectiveTier = frozen[item.id] ?? item.tier
        return (effectiveTier == .held || effectiveTier == .heldOld) && !shownReading.contains(item.id)
    }

    // MARK: Updates

    /// The mailbox confirmed a change to one mail: the store's list takes it (nil: the mail left the inbox) without a
    /// redraw, because the optimistic change already shows exactly this; clearing that change redraws.
    public func settleInStore(_ id: Int64, _ change: (MailItem) -> MailItem?) {
        guard let n = base.firstIndex(where: { $0.id == id }) else { return }
        if let changed = change(base[n]) { base[n] = changed } else { base.remove(at: n) }
    }

    /// New items from the store or after an action. An open mail keeps its tier until the reader closes.
    public func update(items: [MailItem]) {
        base = items
        storeLoaded = true
        takeArrivals(render: false)
        render()
    }

    /// New mail from the store: held for its first decision, then inserted or kept behind the pill.
    private func takeArrivals(render now: Bool = true) {
        // Beside the list (two panes) the reader is always open, and new mail at the top of the list moves nothing else.
        let inPlace = MailArrivals.insertsInPlace(atTop: listAtTop, readerOpen: openID != nil && layout == .single,
                                                  windowActive: windowActive)
        let before = arrivals
        arrivals.receive(base, awaiting: awaitingTriage, now: wallClock(), inPlace: inPlace)
        // A personal agent's mail is never an arrival here: it is known at once, so it neither waits nor joins the pill.
        if hidesAny { arrivals.admit(Set(base.filter { !listable($0) }.map(\.id))) }
        scheduleRelease()
        if now, arrivals != before { render() }
    }

    /// Wakes when the oldest held row has waited its five seconds.
    private func scheduleRelease() {
        holdTimer?.cancel()
        guard let at = arrivals.nextRelease else { holdTimer = nil; return }
        let wait = max(0, at.timeIntervalSince(wallClock())) + 0.05
        holdTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            self?.takeArrivals()
        }
    }

    /// The "N new" pill's mail, newest first.
    public var bufferedItems: [MailItem] {
        let ids = Set(arrivals.buffered)
        let filter = accountFilter
        return base.filter {
            ids.contains($0.id) && (filter == nil || MailAccountDirectory.matches($0.account, filterID: filter!))
        }.sorted { $0.ts > $1.ts }
    }

    /// The pill: the waiting mail joins the list and the list scrolls to the top. The selection stays.
    public func mergeArrivals() {
        guard !arrivals.buffered.isEmpty else { return }
        arrivals.merge()
        render()
        scrollToTopRequest += 1
    }

    /// Opening a mail from elsewhere (the Brief, a tracker) when it is still waiting for its first decision or behind
    /// the pill: it joins the list now, with the rest of the pill's mail, so the reader can open it in full.
    public func reveal(_ id: Int64) {
        guard arrivals.hidden.contains(id) else { return }
        arrivals.admit([id])
        if !arrivals.buffered.isEmpty { arrivals.merge() }
        render()
        scrollToTopRequest += 1
    }

    /// Opens a mail from elsewhere: from the list when it is there, else as a mail beyond the list (Reply still works).
    public func openFromElsewhere(_ item: MailItem) {
        reveal(item.id)
        let known = items.first { $0.id == item.id } ?? base.first { $0.id == item.id } ?? item
        openResult(known)
    }

    /// `items` = the store's items, less the arrivals not shown yet, with the optimistic overlay applied.
    private func render() {
        overlay.prune(base: base)
        let previous = openItem
        let hidden = arrivals.hidden
        self.items = overlay.apply(hidden.isEmpty ? base : base.filter { !hidden.contains($0.id) })
        let gone = openID.flatMap { id in items.contains(where: { $0.id == id }) || outsideOpen?.id == id ? nil : id }
        // The open mail left because of the reader's own action (Archive, Later, …): the next mail opens in its place,
        // as in Apple Mail. Our own change from another screen (the Brief) closes the reader. Left for another reason
        // (another device, a server rule): the reader stays open on it with "Archived on another device".
        let advance = gone != nil && gone == advanceFrom
        if let gone, !advance {
            let ours = !(overlay.changes[gone]?.isEmpty ?? true)
            if !ours, let previous, previous.id == gone { departed = previous } else if departed?.id != gone { closeReader() }
        }
        if departed != nil, let id = openID, items.contains(where: { $0.id == id }) { departed = nil }   // it came back
        settle(keeping: selectedID)
        if advance { openSelectedOrClose(leaving: gone) }
        keepReaderFilled()
        if let searchText { setSearch(searchText) }
    }

    /// The mail whose departure should open the next one, set by the reader's own actions.
    var advanceFrom: Int64?

    /// Opens the mail now selected (the next one in the list), or closes the reader when none is left.
    private func openSelectedOrClose(leaving id: Int64?) {
        advanceFrom = nil
        let next = nextItem(after: id)
        closeReader()
        if let next {
            if let row = rows.first(where: { $0.item?.id == next.id }) { selectedID = row.id }
            open(next)
        }
    }

    /// The selected mail, or, when the selection is still on the mail that is leaving (a replied mail moves to
    /// Earlier), the next selectable mail below it (the one above when it was last).
    private func nextItem(after id: Int64?) -> MailItem? {
        let usable: (MailRow) -> Bool = { $0.isSelectable && $0.item != nil && $0.item?.id != id }
        guard let at = rows.firstIndex(where: { $0.id == selectedID }) ?? rows.firstIndex(where: { $0.item?.id == id }) else {
            return rows.first(where: usable)?.item
        }
        if rows[at].item?.id != id, rows[at].item != nil { return rows[at].item }
        let below = rows[(at + 1)...].first(where: usable)
        let above = rows[..<at].last(where: usable)
        return (below ?? above)?.item
    }

    private func settle(keeping key: String?) {
        let at = rows.firstIndex { $0.id == selectedID } ?? 0
        var shown = hidesAny ? items.filter(listable) : items
        if let accountFilter {
            shown = shown.filter { MailAccountDirectory.matches($0.account, filterID: accountFilter) }
        }
        let listed = listDays.map { MailRetention.listed(shown, days: $0, now: Timestamp(listClock().timeIntervalSince1970)) } ?? shown
        let caps = calmness.mailCaps
        let sent = accountFilter.map { f in sentItems.filter { MailAccountDirectory.matches($0.account, filterID: f) } } ?? sentItems
        if organization == .importantRecent {
            shownReading = Set(MailFeed.worthReading(listed.filter { $0.later == nil }, cap: caps.readingRows, frozen: frozen).map(\.id))
            rows = MailFeed.build(items: listed, expanded: expanded, frozen: frozen, conversations: conversations, noAccount: !hasAccount,
                                  sent: sent, caps: caps)
        } else {
            shownReading = []
            rows = MailFeed.organized(items: listed, mode: organization, expanded: expanded, noAccount: !hasAccount)
        }
        var threads: [Int64: [MailItem]] = [:]
        for row in rows where !row.related.isEmpty {
            guard let lead = row.item else { continue }
            let all = [lead] + row.related
            for it in all { threads[it.id] = all }
        }
        self.threads = threads
        heldCue.update(groups: rows.compactMap(\.group))
        if let peek = peekID, !rows.contains(where: { $0.id == peek && canPeek($0) }) { peekID = nil }
        guard !rows.isEmpty else { selectedID = nil; return }
        var i = key.flatMap { k in rows.firstIndex { $0.id == k } } ?? min(max(at, 0), rows.count - 1)
        while i < rows.count, !rows[i].isSelectable { i += 1 }
        if i >= rows.count {
            i = rows.count - 1
            while i >= 0, !rows[i].isSelectable { i -= 1 }
        }
        selectedID = i >= 0 ? rows[i].id : nil
    }

    // MARK: Selection and groups

    public func select(_ id: String) {
        guard let row = rows.first(where: { $0.id == id }), row.isSelectable else { return }
        selectedID = id
        // Two panes: the reader always shows the selected mail. A group line leaves it on the last mail.
        if isReading || layout == .split, let item = row.item { open(item) }
    }

    public func move(_ delta: Int) {
        if isSearching {
            guard !searchResults.isEmpty else { return }
            guard let i = searchResults.firstIndex(where: { $0.id == openID }) else {
                openResult(delta >= 0 ? searchResults[0] : searchResults[searchResults.count - 1])
                return
            }
            let next = i + delta
            guard searchResults.indices.contains(next) else { return }
            openResult(searchResults[next])
            return
        }
        guard var n = rows.firstIndex(where: { $0.id == selectedID }) else {
            if let first = rows.first(where: \.isSelectable) { select(first.id) }
            return
        }
        n += delta
        while n >= 0, n < rows.count, !rows[n].isSelectable { n += delta }
        guard n >= 0, n < rows.count else { return }
        select(rows[n].id)
    }

    public func toggleGroup(_ cat: String, open want: Bool? = nil) {
        // By topic / By sender groups start open: their key in `expanded` means closed.
        let inverted = cat.hasPrefix(MailFeed.organizedPrefix)
        let isOpen = expanded.contains(cat) != inverted
        let open = want ?? !isOpen
        guard open != isOpen else { return }
        if open != inverted { expanded.insert(cat) } else { expanded.remove(cat) }
        settle(keeping: cat.hasPrefix("x:") ? selectedID : "g:" + cat)
        if open && HeldBulk.eligible(cat) { heldCue.advance() }      // a held group opened: Held back was seen
        keepReaderFilled()      // two panes after "All caught up": an opened group's mail shows in the reader
    }

    /// The held-back cue (Mail's title row, the Brief's line): scrolls to Held back, opens the groups that hold new
    /// mail and moves the watermark. The selection stays where it was.
    public func showHeldBack() {
        let fresh = Set(heldCue.cue.ids)
        let opening = rows.compactMap(\.group).filter { g in
            HeldBulk.eligible(g.cat) && !g.open && g.items.contains { fresh.contains($0.id) }
        }
        if !opening.isEmpty {
            for g in opening { expanded.insert(g.cat) }
            settle(keeping: selectedID)
        }
        heldCue.advance()
        heldCue.requestScroll()
    }

    /// Space: opens the selected compact row in place (the full summary and the quick actions), or folds it back. Cards
    /// already show everything, so only compact rows peek. Returns whether the key was used.
    @discardableResult
    public func togglePeek(_ id: String? = nil) -> Bool {
        if let id, id != selectedID { select(id) }
        guard let row = selectedRow, canPeek(row) else { return false }
        peekID = peekID == row.id ? nil : row.id
        return true
    }

    /// Return: a group opens or closes; a mail opens in the reader.
    public func activate(_ id: String? = nil) {
        if isSearching, id == nil {
            if let target = searchResults.first(where: { $0.id == openID }) ?? searchResults.first {
                openResult(target)
            }
            return
        }
        if let id { select(id) }
        guard let row = selectedRow else { return }
        if let g = row.group { toggleGroup(g.cat) }
        else if let item = row.item {
            // A Sent row is beyond the list: it opens like a search result, read-only, with its thread.
            if row.id.hasPrefix("i:\(MailFeed.sentGroup):") { openResult(item) } else { open(item) }
        }
    }

    // MARK: Reader

    public func open(_ item: MailItem) {
        if frozen[item.id] == nil { frozen[item.id] = item.tier }   // it keeps its place until the reader closes
        if compose?.itemID != item.id { compose = nil }
        if webPage?.itemID != item.id { webPage = nil }
        let fresh = openID != item.id
        if outsideOpen?.id != item.id { outsideOpen = nil }
        if fresh { advanceFrom = nil; if departed?.id != item.id { departed = nil } }
        openID = item.id
        if fresh { onOpen(item) }
    }

    // MARK: Newsletters teach Feeds (4 December 2026)

    /// Tells the runtime what was done with a newsletter, once per mail and act this session. Other mail is ignored.
    public func noteNewsletter(_ kind: FeedSignalKind, _ item: MailItem) {
        guard let newsletterSignal, MailNewsletterSignals.counts(item),
              newsletterNoted.insert("\(kind.rawValue):\(item.id)").inserted else { return }
        newsletterSignal(item, kind)
    }

    /// The reader came on screen in the key window, or left it: the open newsletter's reading time runs or pauses.
    public func setReaderActive(_ on: Bool) {
        guard on != readerActive else { return }
        readerActive = on
        if on { newsletterVisit?.clock.resume(at: wallClock()) } else { newsletterVisit?.clock.pause(at: wallClock()) }
    }

    /// The open mail changed: the newsletter that left becomes one signal by its reading time (never a bounce: Mail
    /// has no For you), and the next one's clock starts.
    private func newsletterDwell() {
        let at = wallClock()
        if var v = newsletterVisit {
            v.clock.pause(at: at)
            if let kind = ReadingTime.signal(seconds: v.clock.elapsed(at: at), reachedEnd: v.clock.reachedEnd, fromForYou: false) {
                noteNewsletter(kind, v.item)
            }
        }
        newsletterVisit = nil
        guard let id = openID else { return }
        openedHere.insert(id)
        guard newsletterSignal != nil, let item = openItem, MailNewsletterSignals.counts(item) else { return }
        var clock = ReadingClock()
        if readerActive { clock.resume(at: at) }
        newsletterVisit = (item, clock)
    }

    /// The open newsletter's reading time so far (tests).
    var newsletterSeconds: TimeInterval { newsletterVisit?.clock.elapsed(at: wallClock()) ?? 0 }

    public func closeReader() {
        guard openID != nil else { return }
        departed = nil
        outsideOpen = nil
        compose = nil
        webPage = nil
        editorFocused = false
        translation = nil
        overflowID = nil
        openID = nil
        let thaw = !frozen.isEmpty
        frozen = [:]
        if thaw { settle(keeping: selectedID) }
    }

    // MARK: Actions

    /// Runs an action on the current mail. Pin and read toggle on the mail's state.
    public func perform(_ requested: MailAction, on target: MailItem? = nil) {
        followUps?.dismissNotice()      // a newer action owns Z, not an older Track toast
        startAction(requested, on: target)
    }

    /// The same as `perform`, but returns only once the mailbox has confirmed the change, or refused it and the mail is
    /// back as the store has it. The phone's intents use this, so the Mac acknowledges the real outcome, never the
    /// optimistic one (docs/proposals/2026-12-06-iphone-architecture.md §10, amendment 2).
    public func performConfirmed(_ action: MailAction, on item: MailItem) async -> Result<MailActionOutcome, MailActionError> {
        guard let outcome = startAction(action, on: item) else { return .failure(MailActionError("Nothing to do for that mail")) }
        return await outcome.value
    }

    /// The store's mail has been read at least once since launch. Before that, an unknown mail may simply not be loaded
    /// yet, so the phone's intents wait instead of being refused.
    @ObservationIgnored public private(set) var storeLoaded: Bool

    /// The runtime read the store (whether or not anything changed).
    public func markStoreLoaded() { storeLoaded = true }

    /// Starts an action; the task finishes with the mailbox's answer. Nil when nothing goes to the mailbox (teaching).
    @discardableResult
    private func startAction(_ requested: MailAction, on target: MailItem?) -> Task<Result<MailActionOutcome, MailActionError>, Never>? {
        guard let item = target ?? current else { return nil }
        // One teach path: Matters and Does not matter go through Show / Hold back (or the thumbs without teaching).
        if requested == .teachMatters || requested == .teachNotMatters {
            giveFeedback(requested == .teachMatters ? .up : .down, on: item)
            return nil
        }
        let action: MailAction = switch requested {
        case .pin, .unpin: item.pinned ? .unpin : .pin
        case .markRead, .markUnread: item.unread ? .markRead : .markUnread
        default: requested
        }
        if action == .archive, let refusal = MailPresentation.archiveRefusal(item) {
            status = refusal
            return Task { .failure(MailActionError(refusal)) }
        }
        if action == .delete, let refusal = MailPresentation.deleteRefusal(item) {
            status = refusal
            return Task { .failure(MailActionError(refusal)) }
        }
        if action == .archive || action == .delete, item.unread, !openedHere.contains(item.id) { noteNewsletter(.archivedUnopened, item) }
        if action == .reply { startReply(item) }
        if action != .reply { lastBulk = nil }        // Z now takes back this action, not an earlier batch
        // Show the change at once (here and in the Brief): the row leaves and the selection, or the reader, moves on in
        // this call. The mailbox confirms it off the main actor, or the mail goes back as it was.
        let signpost = MailSignposts.signposter.beginInterval("mail.action")
        status = MailOptimism.progress(action)
        let change = MailChange.action(action)
        let shows = MailOptimism.apply(action, to: item) != .some(item)
        if shows, item.id == openID { advanceFrom = item.id }
        if shows { overlay.add(change, to: item.id) }
        MailSignposts.signposter.endInterval("mail.action", signpost)
        let actions = actions, overlay = overlay
        let answer = ActionAnswer()
        let chain = chained { [weak self] in
            do {
                let outcome = try await actions.perform(action, on: item)
                if shows { overlay.remove(change, from: item.id) }
                self?.status = outcome.message + (outcome.undoable ? " · Z to undo" : "")
                answer.result = .success(outcome)
            } catch {
                if shows { overlay.remove(change, from: item.id) }
                self?.status = MailOptimism.failure(action, error)
                answer.result = .failure(error as? MailActionError ?? MailActionError("That did not work"))
            }
        }
        return Task { @MainActor in
            await chain.value
            return answer.result ?? .failure(MailActionError("That did not work"))
        }
    }

    /// The mail is handled the moment Send is pressed: it leaves Matters now, Still relevant and Still to do (a pin
    /// stays a pin). The reader keeps it open with the result until Done or Esc.
    private func showReplied(_ id: Int64) {
        guard !overlay.has(.replied, on: id) else { return }
        frozen[id] = nil            // an open mail normally keeps its place; a replied one leaves at once
        overlay.add(.replied, to: id)
    }

    /// Undo, a failed send or an uncertain one: the mail is back where the store has it.
    private func takeBackReplied(_ id: Int64) {
        overlay.remove(.replied, from: id)
    }

    /// A row's checkmark: Archive, or Delete (moves to Trash) per Settings → Mail. The row leaves at once, the next one
    /// takes its place, and Z undoes it, as for E.
    public func dismiss(_ item: MailItem) {
        if let row = rows.first(where: { $0.item?.id == item.id }) { selectedID = row.id }
        perform(checkmark.action, on: item)
    }

    // MARK: Read later takes it out

    /// Read later (Q, the pill, the menu; 3 December 2026, Marc: "When adding to Later, Read later, etc, emails …
    /// should be removed from the list"): the mail leaves the list at once and the next one takes its place. It is
    /// hidden in Counterphase only; the mailbox is not touched, and the Reading list keeps its own copy. Undo (the
    /// toast or Z) shows it again and calls `undo`, which takes the save back and returns the line to show.
    public func setAside(_ item: MailItem, notice: String, undo: @escaping @MainActor () -> String) {
        if item.id == openID { advanceFrom = item.id }
        overlay.add(.hidden, to: item.id)
        lastBulk = nil
        asideUndo = undo
        let actions = actions, overlay = overlay
        chained { [weak self] in
            do {
                let receipt = try await actions.hide([item.id])
                guard let self else { return }
                self.lastBulk = .aside(receipt)
                self.showBulk(notice, tone: .done, canUndo: true)
            } catch {
                // Hiding is not available (a preview): the save stands and the mail stays.
                overlay.remove(.hidden, from: item.id)
                self?.asideUndo = nil
                self?.status = notice
            }
        }
    }

    /// Takes the save back when a Read later is undone.
    @ObservationIgnored var asideUndo: (@MainActor () -> String)?
    /// Takes a favourite change back (`noteFavourite`).
    @ObservationIgnored var favouriteUndo: (@MainActor () -> String)?
    /// `*`, the star and the menu: add the sender to favourites or remove them (the shell, FavouriteSenders.swift).
    @ObservationIgnored public var toggleFavourite: (@MainActor (MailItem) -> Void)?

    // MARK: Reply

    /// Opens the reader on the mail with a reply box (or keeps the one already there). A reply kept on this Mac from
    /// before comes back exactly as it was, and is never regenerated over. `choice` (1-based) previews that answer.
    /// Inbox mail, or stored mail opened from search (archived, sent): real mail, so it may be answered too.
    public func canReply(_ item: MailItem) -> Bool { item.inbox || (outsideOpen?.id == item.id && item.id > 0) }

    /// The mail a reply box or a waiting send belongs to. It need not be in the list: it may be open from beyond it
    /// (a search result, an archived order), or have left while open ("Archived on another device"). Every reply,
    /// draft and send handler looks here, so the box never opens on a mail its buttons cannot find.
    func composeItem(_ id: Int64) -> MailItem? {
        items.first { $0.id == id } ?? (outsideOpen?.id == id ? outsideOpen : nil) ?? (departed?.id == id ? departed : nil)
            ?? (sendingItem?.id == id ? sendingItem : nil)
    }

    /// Whether opening a mail should automatically kick off on-device/cloud summarisation.
    /// Never auto-summarises while the user is composing a reply to this mail, composing a new message,
    /// viewing their own Sent message, or when the mail already has a summary (even if the active model changed).
    public static func shouldAutoSummariseOnOpen(item: MailItem, composingItemID: Int64?, hasNewCompose: Bool) -> Bool {
        if item.mine { return false }
        if composingItemID == item.id { return false }
        if hasNewCompose { return false }
        if !item.summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        if item.summarised { return false }
        return true
    }

    public func startReply(_ item: MailItem, all: Bool = false, choice: Int? = nil) {
        guard canReply(item) else { return }
        replyStarted?()
        refreshQuickRecipients?()
        guard compose?.itemID != item.id else {
            open(item)
            if all != (compose?.mode == .replyAll) { setReplyMode(all ? .replyAll : .reply) }
            if let choice { pickChoice(choice) }
            return
        }
        let ctx = replyContext(item) ?? .fallback(item)
        let set = all && ctx.canReplyAll ? ctx.replyAll : ctx.reply
        var c = ReplyCompose(itemID: item.id, to: set.to, cc: set.cc, subject: ctx.subject, mode: all && ctx.canReplyAll ? .replyAll : .reply,
                             canReplyAll: ctx.canReplyAll, quote: ctx.quote)
        c.fromOptions = ctx.fromOptions
        c.fromAccountID = ctx.defaultFrom?.accountID
        c.fromAddress = ctx.defaultFrom?.address
        c.canSend = ctx.defaultFrom?.canSend ?? actions.canSend(item)
        c.canArchive = item.inbox && MailPresentation.archiveRefusal(item) == nil
        let insight = insights[item.id]
        c.choices = Array((insight?.replies ?? []).prefix(3))
        c.question = insight?.question ?? ""
        if let kept = replyAutosave.load(item.id) {
            c.text = kept.text
            if !kept.to.isEmpty { c.to = kept.to }
            c.cc = kept.cc; c.bcc = kept.bcc
            c.subject = kept.subject.isEmpty ? c.subject : kept.subject
            c.mode = kept.mode
            c.showCcBcc = !kept.cc.isEmpty || !kept.bcc.isEmpty
            if let session = kept.session { c.session = session }
            if let acc = kept.fromAccountID {
                if let match = c.fromOptions.first(where: { $0.accountID == acc && (kept.fromAddress == nil || $0.address == kept.fromAddress?.lowercased()) }) {
                    c.fromAccountID = match.accountID
                    c.fromAddress = match.address
                    c.canSend = match.canSend
                } else if c.fromOptions.isEmpty {
                    c.fromAccountID = acc
                    c.fromAddress = kept.fromAddress
                }
            }
            status = "Your unsaved reply is back"
        }
        compose = c
        open(item)
        if let choice, c.bodyEmpty { pickChoice(choice) }
    }

    /// Changes which account/address this reply will be sent from (this reply only).
    public func setReplyFrom(_ option: ReplyFromOption) {
        guard var c = compose, c.isEditable else { return }
        c.fromAccountID = option.accountID
        c.fromAddress = option.address
        c.canSend = option.canSend
        c.notice = nil
        compose = c
    }

    /// Reply or Reply all: the recipients switch, the text stays. A proposal made for the other recipients is dropped.
    public func setReplyMode(_ mode: ReplyCompose.Mode) {
        guard var c = compose, c.isEditable, let item = composeItem(c.itemID) else { return }
        let ctx = replyContext(item) ?? .fallback(item)
        guard mode == .reply || ctx.canReplyAll else { return }
        let set = mode == .replyAll ? ctx.replyAll : ctx.reply
        c.mode = mode
        c.to = set.to
        c.cc = set.cc
        c.showCcBcc = c.showCcBcc || !set.cc.isEmpty
        c.revision += 1
        compose = c
    }

    /// Every change to the reader's text comes through here: the first typed, pasted or dictated character replaces the
    /// grey proposal, and the "Drafted by Counterphase" margin goes at the first edit.
    public func updateText(_ new: String) {
        guard var c = compose, c.text != new, c.isEditable else { return }
        c.text = new
        c.revision += 1
        if c.ghost != nil { c.ghost = nil; c.chosen = nil }
        c.draftedByCounterphase = false
        c.notesBefore = nil
        c.notice = nil
        c.confirmingDiscard = false
        if case .failed = c.phase { c.phase = .writing }
        compose = c
    }

    /// A key from the editor. Returns true when the composer used it (the editor then ignores it).
    @discardableResult
    public func composeKey(_ key: ComposeKey) -> Bool {
        guard let c = compose, c.isEditable else { return false }
        switch ComposeKeys.route(key, c.keyState) {
        case .acceptGhost: acceptGhost()
        case .dismissGhost: dismissGhost()
        case .cancel: cancelReply()
        case .send: send()
        case .sendAndArchive: sendAndArchive()
        case .save: saveReply()
        case .writeItOut: writeItOut()
        case .nextGap: jumpToGap(forward: true)
        case .previousGap: jumpToGap(forward: false)
        case .pickChoice(let n): pickChoice(n)
        case .explain(let line):
            if key == .commandShiftReturn, c.canSend, !c.canArchive,
               let item = composeItem(c.itemID), let refusal = MailPresentation.archiveRefusal(item) {
                compose?.notice = refusal
            } else {
                compose?.notice = line
            }
        case .pass: return false
        }
        return true
    }

    /// The writer's first name, for the greeting: the sign-off of the latest message before the From name ("Hi Chris,"
    /// on mail from a shared address signed Chris); nil (plain "Hi,") when the writer is the owner or unknown.
    func firstName(_ item: MailItem) -> String? {
        let insight = insights[item.id]?.writer
        guard let text = messageText(item) else { return insight?.greetingName ?? writer(item, text: item.snippet)?.greetingName }
        let modelWriter = insight.flatMap { $0.source == .model ? $0.name : nil }
        return ReplyWriter.resolve(text: text, displayName: item.from, address: item.addr, modelWriter: modelWriter, owner: owner)?
            .greetingName
    }

    func writer(_ item: MailItem, text: String) -> ReplyWriter? {
        ReplyWriter.resolve(text: text, displayName: item.from, address: item.addr, owner: owner)
    }

    /// The frame is left out in a same-day ongoing exchange (the previous message in the conversation came today).
    func omitsFrame(_ item: MailItem) -> Bool {
        let earlier = conversation(of: item).filter { $0.id != item.id && $0.ts <= item.ts }.map(\.ts).max()
        return ReplyFrame.omits(previousMessage: earlier.map { Date(timeIntervalSince1970: TimeInterval($0)) },
                                now: Date(timeIntervalSince1970: TimeInterval(item.ts)), calendar: clock.calendar)
    }

    /// The body in the reader's greeting and closing: the ones they set, else the learned ones for this mail,
    /// localised to the reply's language (so a French reply greets with "Bonjour" and closes with "Meilleures salutations,").
    func framed(_ body: String, for item: MailItem, hint: ReplyStyleHint?? = nil) -> String {
        let sample = body.trimmingCharacters(in: .whitespacesAndNewlines)
        let lang = NLLanguageRecognizer.dominantLanguage(for: sample.isEmpty ? (item.subject + " " + item.snippet) : sample)?.rawValue
        return ReplyStyle.frame(explicit: frame, hint: hint ?? replyStyle(item), language: lang)
            .apply(body: body, firstName: firstName(item), omit: omitsFrame(item))
    }

    /// 1, 2 or 3 while the body is empty, or a choice pill: shows that answer in grey. No model call.
    public func pickChoice(_ n: Int) {
        guard var c = compose, c.isEditable, c.bodyEmpty, c.choices.indices.contains(n - 1),
              let item = composeItem(c.itemID) else { return }
        let choice = c.choices[n - 1]
        c.chosen = n - 1
        c.instructionOpen = false
        c.ghost = ReplyGhost(text: framed(choice.body, for: item), label: choice.label)
        c.styleCard = nil
        c.notice = nil
        compose = c
    }

    /// Tab, → on an empty body, "Use reply" or a click on a word: the proposal becomes the reader's text. `caretOffset`
    /// is where in the proposal the click landed (the caret goes there); nil puts it at the end.
    public func acceptGhost(caretOffset: Int? = nil) {
        guard var c = compose, c.isEditable, let g = c.ghost else { return }
        if g.below { c.notesBefore = c.text }
        c.text = g.text
        c.proposed = g.text
        c.revision += 1
        c.ghost = nil
        c.chosen = nil
        c.instructionOpen = false
        c.draftedByCounterphase = true
        c.caret = min(caretOffset ?? g.text.utf16.count, g.text.utf16.count)
        c.notice = ReplyGaps.count(in: g.text) > 0 ? "Tab jumps to each gap in square brackets" : nil
        compose = c
    }

    /// Esc on a proposal: it goes; the box stays.
    public func dismissGhost() {
        guard compose?.ghost != nil else { return }
        compose?.ghost = nil
        compose?.chosen = nil
    }

    /// "Put my notes back" after ⌘J's reply replaced them.
    public func restoreNotes() {
        guard var c = compose, let notes = c.notesBefore else { return }
        c.text = notes
        c.revision += 1
        c.notesBefore = nil
        c.draftedByCounterphase = false
        c.proposed = nil
        c.styleCard = nil
        compose = c
    }

    /// The view tells whether all of the proposal is on screen.
    public func setGhostFullyVisible(_ visible: Bool) {
        if compose?.ghostFullyVisible != visible { compose?.ghostFullyVisible = visible }
    }

    /// The view has applied the caret or selection request.
    public func caretApplied() {
        if compose?.caret != nil { compose?.caret = nil }
        if compose?.selection != nil { compose?.selection = nil }
    }

    /// Tab between gaps such as [time]: the whole gap is selected, so typing replaces it.
    public func jumpToGap(forward: Bool, from location: Int? = nil) {
        guard let c = compose else { return }
        let at = location ?? c.caret ?? 0
        let gap = forward ? ReplyGaps.next(after: at, in: c.text) : ReplyGaps.previous(before: at, in: c.text)
        guard let gap else { return }
        compose?.selection = gap
        compose?.caret = NSMaxRange(gap)
        let label = (c.text as NSString).substring(with: gap)
        compose?.notice = ReplyGaps.hint(label)
    }

    /// "Other…": shows the line "What would you like to say?".
    public func openInstruction() {
        guard compose?.isEditable == true else { return }
        compose?.instructionOpen = true
        compose?.ghost = nil
        compose?.chosen = nil
    }

    public func closeInstruction() {
        compose?.instructionOpen = false
        compose?.instruction = ""
    }

    /// Return in the instruction line: one call, the answer in grey.
    public func submitInstruction() {
        guard let c = compose, c.isEditable, c.bodyEmpty else { return }
        let words = c.instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        propose(ReplyDraftAsk(instruction: words, question: c.question.isEmpty ? nil : c.question), working: .instruction,
                intentKey: "instruction:" + words, below: false, label: "Your words")
    }

    /// ⌘J "Write it out": the reader's notes in the body become a full reply, shown in grey below them.
    public func writeItOut() {
        guard let c = compose, c.isEditable, c.hasText else { return }
        let gist = c.text.trimmingCharacters(in: .whitespacesAndNewlines)
        propose(ReplyDraftAsk(gist: gist, question: c.question.isEmpty ? nil : c.question), working: .writeOut,
                intentKey: "gist:" + gist, below: true, label: "Written out")
    }

    /// One drafting call, cached by `ReplyCacheKey`, shown only if the compose session and body revision still match.
    private func propose(_ ask: ReplyDraftAsk, working: ReplyCompose.Working, intentKey: String, below: Bool, label: String) {
        guard let c = compose, c.working == nil, let item = composeItem(c.itemID) else { return }
        let hint = replyStyle(item)
        let key = cacheKey(item, compose: c, intent: intentKey, hint: hint)
        let card = hint.flatMap { $0.isEmpty ? nil : ($0.card.isEmpty ? "Your past replies to this person" : $0.card) }
        if let hit = proposals[key] {
            compose?.ghost = ReplyGhost(text: framed(hit, for: item, hint: hint), below: below, label: label)
            compose?.styleCard = card
            if working == .instruction {
                compose?.instructionOpen = false
                compose?.instruction = ""
            }
            return
        }
        guard let draft = draftReply else {
            compose?.notice = "No model is set up for drafts; choose one in Settings → AI & Usage"
            return
        }
        let token = GenerationToken(session: c.session, revision: c.revision)
        compose?.working = working
        compose?.notice = nil
        pending = Task { [weak self] in
            let result = await draft(item, ask)
            guard let self else { return }
            // A late answer for another box, or for text the reader has since changed, is dropped.
            guard let now = self.compose, now.session == token.session else { return }
            self.compose?.working = nil
            guard now.revision == token.revision, now.isEditable else { return }
            switch result {
            case .proposal(let body):
                self.proposals[key] = body
                self.compose?.ghost = ReplyGhost(text: self.framed(body, for: item, hint: hint), below: below, label: label)
                self.compose?.styleCard = card
                self.compose?.instructionOpen = false
                self.compose?.instruction = ""
            case .unavailable: self.compose?.notice = "No model is set up for drafts; choose one in Settings → AI & Usage"
            case .refused: self.compose?.notice = "The model would not draft this one; write it yourself"
            case .failed(let why): self.compose?.notice = why
            }
        }
    }

    /// What a proposal depends on: a new message, other recipients, another intent, model, greeting, learned style or
    /// written instructions make a new one.
    func cacheKey(_ item: MailItem, compose c: ReplyCompose, intent: String, hint: ReplyStyleHint?? = nil) -> ReplyCacheKey {
        let latest = conversation(of: item).last(where: { !$0.mine })?.mid ?? item.mid
        let hint = hint ?? replyStyle(item)
        return ReplyCacheKey(account: item.account, latestMessage: latest.isEmpty ? String(item.id) : latest,
                             recipients: c.to + c.cc + c.bcc, intent: intent, language: hint?.language ?? "",
                             promptVersion: draftVersion, model: draftVersion,
                             styleRevision: ReplyStyle.revision(frame: ReplyStyle.frame(explicit: frame, hint: hint), hint: hint,
                                                                instructions: replyInstructions))
    }

    /// Esc or Discard. A reply with text asks first; asking again (or Discard) throws it away.
    public func cancelReply() {
        guard let c = compose else { return }
        if c.ghost != nil { dismissGhost(); return }
        if c.instructionOpen { closeInstruction(); return }
        if c.hasText, !c.isDone, !c.confirmingDiscard, c.isEditable {
            compose?.confirmingDiscard = true
            return
        }
        guard c.isEditable || c.isDone else { return }
        discardReply()
    }

    /// Throws the reply away, here and in the local copy.
    public func discardReply() {
        let sent = compose?.isSent == true ? compose?.itemID : nil
        if let id = compose?.itemID { replyAutosave.clear(id) }
        compose = nil
        editorFocused = false
        // Done or Esc after a send: the mail has left the to-do lists, so the next mail opens (as after Archive);
        // with nothing left, the reader closes.
        if let sent, openID == sent { openSelectedOrClose(leaving: sent) }
    }

    /// "Keep writing" after Esc asked.
    public func keepWriting() { compose?.confirmingDiscard = false }

    /// Saves the reply to Drafts (allowed with gaps). The box then says "Saved to Drafts" and offers Open in Mail.
    public func saveReply() {
        guard var c = compose, c.canSave, let item = composeItem(c.itemID) else { return }
        c.phase = .saving
        c.confirmingDiscard = false
        c.ghost = nil
        compose = c
        status = "Saving to Drafts…"
        let actions = actions
        let request = c.request(signature: signature)
        pending = Task { [weak self] in
            do {
                let out = try await actions.saveDraft(request, replyingTo: item)
                if self?.compose?.itemID == item.id { self?.compose?.phase = .saved(openInMail: out.openInMail) }
                self?.replyAutosave.clear(item.id)
                self?.status = out.message
            } catch {
                let message = (error as? MailActionError)?.message ?? "Not saved."
                if self?.compose?.itemID == item.id { self?.compose?.phase = .failed(message) }
                self?.status = message
            }
        }
    }

    // MARK: Send with Undo

    /// Send: valid recipients, a non-empty body of the reader's own (a proposal must be accepted first) and no gaps.
    /// Nothing leaves until the undo pause runs out; Undo puts the box back exactly as it was.
    public func send() {
        performSend(archiveAfter: false)
    }

    /// Send & archive (⇧⌘↩): sends after the normal undo pause, then archives the thread through the existing archive
    /// path with its normal Undo. If the send is undone or fails, nothing is archived.
    public func sendAndArchive() {
        performSend(archiveAfter: true)
    }

    private func performSend(archiveAfter requestedArchive: Bool) {
        guard var c = compose, c.isEditable, pendingSend == nil, let item = composeItem(c.itemID) else { return }
        if c.ghost != nil { c.notice = "Use the reply first (Tab), then Send"; compose = c; return }
        if c.totalAttachmentBytes > OutgoingAttachment.maxTotalBytes {
            c.notice = "Attachments are over 25 MB. Remove one to send."
            compose = c
            return
        }
        if let blocker = c.sendBlocker { c.notice = blocker.message; compose = c; return }
        if requestedArchive {
            if let refusal = MailPresentation.archiveRefusal(item) {
                c.notice = refusal
                compose = c
                return
            }
            if !item.inbox {
                c.notice = "This mail is already out of the inbox; press ⌘↩ to send"
                compose = c
                return
            }
        }
        let willArchive = requestedArchive
            || (archiveAfterReply && item.inbox && !item.pinned && MailPresentation.archiveRefusal(item) == nil)
        let snapshot = c
        let seconds = Double(UndoSendDelay.clamp(undoSendSeconds))
        let until = wallClock().addingTimeInterval(seconds)
        c.phase = .pendingSend(until: until)
        c.confirmingDiscard = false
        c.notice = nil
        compose = c
        pendingSend = PendingSend(itemID: item.id, snapshot: snapshot, until: until, phase: .waiting, archiveAfter: willArchive)
        sendingItem = item
        let request = snapshot.request(signature: signature)
        recordLocalSentReply(for: item, snapshot: snapshot, request: request)
        showReplied(item.id)
        if seconds > 0 {
            status = willArchive ? "Sending & archiving in \(Int(seconds)) s · Undo" : "Sending in \(Int(seconds)) s · Undo"
        } else {
            status = "Sending…"
        }
        let session = snapshot.session
        let actions = actions, pause = undoPause
        sendTask = Task { [weak self] in
            if seconds > 0 { do { try await pause(seconds) } catch { return } }       // cancelled by Undo: nothing was sent or archived
            guard !Task.isCancelled, let self, self.pendingSend?.snapshot.session == session else { return }
            self.pendingSend?.phase = .sending
            if self.compose?.session == session { self.compose?.phase = .sending }
            self.status = "Sending…"
            // The SMTP exchange (and its \Answered write) waits for mailbox changes already queued, and changes asked for
            // from now on wait for it; the undo pause above held nothing up.
            let previous = self.actionChain
            let exchange = Task { @MainActor () -> Result<MailSendOutcome, any Error> in
                await previous?.value
                do { return .success(try await actions.send(request, session: session, replyingTo: item)) } catch { return .failure(error) }
            }
            self.actionChain = Task { _ = await exchange.value }
            do {
                let out = try await exchange.value.get()
                self.replyAutosave.clear(item.id)
                self.onReplySent(item, snapshot)
                if snapshot.trackIfNoReply {
                    self.onTrackedSend(item, snapshot.fromAccountID ?? item.account, snapshot.subject, snapshot.to, nil)
                }
                let stored = await self.loadStoredConversation(item.id)
                self.prunePersistedLocalSentReply(for: item, session: session, stored: stored)
                self.pendingSend?.phase = .sent
                if self.compose?.session == session { self.compose?.phase = .sent(openInMail: out.openInMail) }
                if willArchive {
                    await self.archiveCommittedThread(of: item, session: session, stored: stored, sentMessage: out.message)
                } else {
                    self.status = out.message
                }
            } catch {
                let message = (error as? MailActionError)?.message ?? "Not sent."
                // An uncertain send is never retried: the box locks and says to check Sent.
                let uncertain = message.lowercased().contains("may have gone")
                // Not sent, or not known to be: the mail is back in the lists until Check Sent finds the reply.
                self.takeBackReplied(item.id)
                self.removeLocalSentReply(for: item.id, session: session)
                self.pendingSend?.phase = uncertain ? .uncertain : .failed(message)
                if self.compose?.session == session {
                    self.compose?.phase = uncertain ? .uncertain : .failed(message)
                } else if !uncertain, self.compose == nil, self.openID == item.id {
                    var back = snapshot
                    back.phase = .failed(message)
                    self.compose = back
                }
                self.status = message
            }
            self.dismissToastSoon(session)
        }
        pending = sendTask
    }

    /// All archivable inbox messages in `item`'s conversation (`item` first), for Send & archive.
    private func archiveTargetsForThread(of item: MailItem, stored: [MailItem]?) -> [MailItem] {
        var seen = Set<Int64>()
        var out: [MailItem] = []
        func consider(_ m: MailItem) {
            guard m.id > 0, !m.mine, m.inbox, MailPresentation.archiveRefusal(m) == nil, seen.insert(m.id).inserted else { return }
            if let live = base.first(where: { $0.id == m.id }) ?? items.first(where: { $0.id == m.id }) {
                if live.inbox, MailPresentation.archiveRefusal(live) == nil { out.append(live) }
            } else if m.id == item.id {
                out.append(m)
            }
        }
        consider(item)
        for m in conversation(of: item, stored: stored) { consider(m) }
        return out
    }

    /// Archives the thread through the existing archive path after a send has committed, preserving normal Undo,
    /// tracker updates and stats.
    private func archiveCommittedThread(of item: MailItem, session: String, stored: [MailItem]?, sentMessage: String) async {
        let targets = archiveTargetsForThread(of: item, stored: stored)
        guard !targets.isEmpty else {
            status = sentMessage
            return
        }
        if targets.count == 1 {
            let target = targets[0]
            let task = startAction(.archive, on: target)
            let result = await task?.value ?? .failure(MailActionError("Could not archive"))
            switch result {
            case .success(let outcome):
                if pendingSend?.snapshot.session == session {
                    pendingSend?.archived = true
                    pendingSend?.canUndoArchive = outcome.undoable
                    pendingSend?.archiveError = nil
                }
                status = "Sent & archived" + (outcome.undoable ? " · Z to undo" : "")
            case .failure(let error):
                if pendingSend?.snapshot.session == session {
                    pendingSend?.archived = false
                    pendingSend?.canUndoArchive = false
                    pendingSend?.archiveError = error.message
                }
                status = "Sent · " + error.message
            }
            return
        }
        let change = MailChange.action(.archive)
        if let open = openID, targets.contains(where: { $0.id == open }) { advanceFrom = open }
        for t in targets { overlay.add(change, to: t.id) }
        lastBulk = nil
        let actions = actions, overlay = overlay
        let box = BulkArchiveBox()
        let chain = chained { [weak self] in
            let out = await actions.archiveAll(targets) { _ in }
            for t in targets { overlay.remove(change, from: t.id) }
            box.outcome = out
            guard let self else { return }
            let undoable = !out.undo.isEmpty
            self.lastBulk = undoable ? .archive(tokens: out.undo, cat: "thread") : nil
        }
        await chain.value
        let out = box.outcome ?? BulkArchiveOutcome()
        if out.failed.isEmpty && !out.archived.isEmpty {
            let undoable = !out.undo.isEmpty
            if pendingSend?.snapshot.session == session {
                pendingSend?.archived = true
                pendingSend?.canUndoArchive = undoable
                pendingSend?.archiveError = nil
            }
            status = "Sent & archived" + (undoable ? " · Z to undo" : "")
        } else if !out.archived.isEmpty {
            let undoable = !out.undo.isEmpty
            if pendingSend?.snapshot.session == session {
                pendingSend?.archived = false
                pendingSend?.canUndoArchive = undoable
                pendingSend?.archiveError = "Archived \(out.archived.count) of \(targets.count)"
            }
            status = "Sent · archived \(out.archived.count) of \(targets.count)" + (undoable ? " · Z to undo" : "")
        } else {
            let why = out.firstError ?? "Could not archive"
            if pendingSend?.snapshot.session == session {
                pendingSend?.archived = false
                pendingSend?.canUndoArchive = false
                pendingSend?.archiveError = why
            }
            status = "Sent · " + why
        }
    }

    private func recordLocalSentReply(for item: MailItem, snapshot: ReplyCompose, request: ReplyRequest) {
        let text = request.signedText.trimmingCharacters(in: .whitespacesAndNewlines)
        let snippet = String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(240))
        let id = nextLocalSentID
        nextLocalSentID -= 1
        let ts = max(Timestamp(wallClock().timeIntervalSince1970), item.ts + 1)
        var sent = MailItem(id: id, mid: "", account: snapshot.fromAccountID ?? item.account,
                            from: "", addr: snapshot.displayFromAddress, subject: snapshot.subject,
                            ts: ts, unread: false, pinned: false, replied: false, inbox: false,
                            snippet: snippet, tier: .earlier)
        sent.mine = true
        sent.toLine = snapshot.to.joined(separator: ", ")
        var list = localSentReplies[item.id] ?? []
        list.removeAll { $0.session == snapshot.session }
        list.append(LocalSentReply(session: snapshot.session, item: sent, fullText: text))
        localSentReplies[item.id] = list
    }

    private func removeLocalSentReply(for itemID: Int64, session: String) {
        guard var list = localSentReplies[itemID] else { return }
        list.removeAll { $0.session == session }
        localSentReplies[itemID] = list.isEmpty ? nil : list
    }

    private func prunePersistedLocalSentReply(for item: MailItem, session: String, stored: [MailItem]?) {
        guard let list = localSentReplies[item.id],
              let local = list.first(where: { $0.session == session }),
              let stored else { return }
        let matched = stored.contains { persisted in
            persisted.mine && Self.sentTurnMatches(persisted: persisted, local: local.item)
        }
        if matched { removeLocalSentReply(for: item.id, session: session) }
    }

    private static func sentTurnMatches(persisted: MailItem, local: MailItem) -> Bool {
        if !local.snippet.isEmpty && persisted.snippet == local.snippet { return true }
        return local.snippet.isEmpty && abs(persisted.ts - local.ts) <= 120
    }

    /// Undo while the pause runs: nothing was sent (or archived), and the box is back exactly as it was.
    public func undoSend() {
        guard let p = pendingSend, p.phase == .waiting else { return }
        sendTask?.cancel()
        sendTask = nil
        pendingSend = nil
        takeBackReplied(p.itemID)
        removeLocalSentReply(for: p.itemID, session: p.snapshot.session)
        if let item = composeItem(p.itemID), openID != p.itemID { openResult(item) }
        compose = p.snapshot
        status = "Not sent. Your reply is back"
    }

    /// Undo on the "Sent & archived" toast (or Z while it shows): moves the archived thread back to the inbox.
    /// The sent reply itself stays sent.
    public func undoSentArchive() {
        guard let p = pendingSend, p.phase == .sent, p.canUndoArchive else { return }
        pendingSend = nil
        undo()
    }

    /// After an uncertain send: looks in Sent (read-only). The box never sends that reply again either way.
    public func checkSent() {
        guard let c = compose, c.phase == .uncertain else { return }
        let actions = actions, session = c.session
        status = "Looking in Sent…"
        pending = Task { [weak self] in
            let found = (try? await actions.checkSent(session: session)) ?? false
            guard let self else { return }
            if found {
                if self.compose?.session == session { self.compose?.phase = .sent(openInMail: nil) }
                self.replyAutosave.clear(c.itemID)
                self.showReplied(c.itemID)
                if let item = self.base.first(where: { $0.id == c.itemID }) ?? self.composeItem(c.itemID) { await actions.markReplied(item) }
                self.status = "It went: the reply is in Sent"
            } else {
                self.status = "Not in Sent yet. If it did not arrive, save a new reply to Drafts and send it from Mail"
            }
        }
    }

    /// "Show" on the send toast after a failed or uncertain send: the reply box again, as it was, with the outcome.
    /// An uncertain reply comes back locked (Check Sent only); it is never sent again from here.
    public func showSendResult() {
        guard let p = pendingSend, p.phase != .waiting, p.phase != .sending,
              let item = composeItem(p.itemID) else { return }
        openResult(item)
        if compose?.session != p.snapshot.session {
            var back = p.snapshot
            switch p.phase {
            case .failed(let message): back.phase = .failed(message)
            case .uncertain: back.phase = .uncertain
            default: back.phase = .sent(openInMail: nil)
            }
            compose = back
        }
        pendingSend = nil
    }

    public func dismissSendToast() {
        guard let p = pendingSend, p.phase != .waiting, p.phase != .sending else { return }
        pendingSend = nil
    }

    private func dismissToastSoon(_ session: String) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(6))
            guard let self, self.pendingSend?.snapshot.session == session, self.pendingSend?.phase != .waiting,
                  self.pendingSend?.phase != .sending else { return }
            self.pendingSend = nil
        }
    }

    private func autosaveCompose() {
        guard let c = compose, c.isEditable else { return }
        if c.hasText {
            replyAutosave.save(ReplyAutosaveEntry(text: c.text, to: c.to, cc: c.cc, bcc: c.bcc, subject: c.subject, mode: c.mode,
                                                  session: c.session, fromAccountID: c.fromAccountID, fromAddress: c.fromAddress,
                                                  updatedAt: wallClock()),
                               for: c.itemID)
        } else {
            replyAutosave.clear(c.itemID)
        }
        draftsRevision += 1
    }

    // MARK: Conversation

    /// The mail in the same conversation (or run of updates) as `item`, oldest first, `item` included.
    /// Prefers the store-backed conversation (including Sent replies and archived turns) and merges any
    /// same-sender cluster rows from the feed and any immediate local sent replies.
    public func conversation(of item: MailItem) -> [MailItem] {
        conversation(of: item, stored: readerConversation?.id == item.id ? readerConversation?.items : nil)
    }

    /// The reader supplies its asynchronously loaded store rows and overlays the latest in-memory mail.
    func conversation(of item: MailItem, stored: [MailItem]?) -> [MailItem] {
        var byID: [Int64: MailItem] = [item.id: item]
        var storedOutbound: [MailItem] = []
        if let stored {
            for hit in stored {
                var m = hit.id == item.id ? item : hit
                m.mine = hit.mine
                if m.toLine.isEmpty { m.toLine = hit.toLine }
                byID[m.id] = m
                if m.mine { storedOutbound.append(m) }
            }
        }
        if let cluster = threads[item.id] {
            for m in cluster where byID[m.id] == nil { byID[m.id] = m }
        }
        if !localSentReplies.isEmpty {
            for key in Array(byID.keys) {
                guard let locals = localSentReplies[key] else { continue }
                for local in locals {
                    let duplicated = storedOutbound.contains { Self.sentTurnMatches(persisted: $0, local: local.item) }
                    if !duplicated { byID[local.item.id] = local.item }
                }
            }
        }
        return byID.values.sorted { $0.ts != $1.ts ? $0.ts < $1.ts : $0.id < $1.id }
    }

    /// Full plain text of a conversation turn: immediate local sent replies first, else the store's body, else the
    /// text read from the mailbox for this session (`loadConversationText`).
    public func conversationMessageText(for item: MailItem) -> String? {
        if item.id < 0 {
            for list in localSentReplies.values {
                if let match = list.first(where: { $0.item.id == item.id }) { return match.fullText }
            }
        }
        if let stored = messageText(item), !stored.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return stored }
        if case .text(let fetched) = conversationTexts[item.id] { return fetched }
        return nil
    }

    /// Where an expanded conversation turn's text stands when this Mac keeps none (7 December 2026): sync stores
    /// bodies for inbox mail only, so your own replies in Sent and older archived turns arrive without one.
    public enum ConversationTextState: Equatable, Sendable {
        case loading
        case text(String)
        /// Could not be read; one plain line says why.
        case unavailable(String)
    }

    /// Texts read from the mailbox for conversation turns this session, by message id. Never written to the store.
    public private(set) var conversationTexts: [Int64: ConversationTextState] = [:]
    /// Reads one message's plain text from its mailbox, read-only (the runtime opens a session). Nil: nothing can be
    /// read, and the turn says its text is not on this Mac.
    @ObservationIgnored public var fetchConversationText: (@MainActor (MailItem) async -> ConversationTextState)?
    /// Fetches run one after another, so Expand all on a long thread opens one mailbox session at a time.
    @ObservationIgnored private var conversationTextTail: Task<Void, Never>?

    static let conversationTextNotKept = "The text of this message is not on this Mac."

    /// The expanded turn's text state for the view: nil when its text is at hand.
    public func conversationTextState(for item: MailItem) -> ConversationTextState? {
        if let text = conversationMessageText(for: item), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
        if let state = conversationTexts[item.id] { return state }
        return fetchConversationText == nil || item.id <= 0 ? .unavailable(Self.conversationTextNotKept) : .loading
    }

    /// An expanded turn with no text on this Mac reads it from the mailbox, once per session (a failure can be
    /// retried by collapsing and expanding the turn again).
    public func loadConversationTextIfNeeded(_ item: MailItem) async {
        guard item.id > 0, let fetch = fetchConversationText else { return }
        if let text = conversationMessageText(for: item), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return }
        switch conversationTexts[item.id] {
        case .loading?, .text?: return
        case .unavailable?, nil: break
        }
        conversationTexts[item.id] = .loading
        let previous = conversationTextTail
        let run = Task { @MainActor [weak self] in
            await previous?.value
            let result = await fetch(item)
            guard let self else { return }
            if case .text(let t) = result, t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                self.conversationTexts[item.id] = .unavailable("This message has no text to show.")
            } else {
                self.conversationTexts[item.id] = result
            }
        }
        conversationTextTail = run
        await run.value
    }

    public func undo() {
        if pendingSend?.canUndoArchive == true { pendingSend = nil }
        if lastBulk != nil { undoBulk(); return }     // the last change was Archive all, thread archive, or Hide
        status = "Undoing…"
        let actions = actions
        chained { [weak self] in
            do { self?.status = try await actions.undo().message } catch {
                self?.status = (error as? MailActionError)?.message ?? "Could not undo that."
            }
        }
    }

    /// L, or the Later pill on a card or in the reader: shows the chooser (`LaterChooser`, four times to click) and
    /// waits for 1–4. Before 3 December 2026 this only set a mode and a status-bar hint, so a click on the pill seemed
    /// to do nothing.
    public func beginLater(for item: MailItem? = nil) {
        if let item, let row = rows.first(where: { $0.item?.id == item.id }) { selectedID = row.id }
        guard let target = item ?? current else { return }
        laterTarget = target
        choosingLater = true
        pickingLater = false
        status = LaterChoice.keysHint
    }

    /// Later's four times, from the real time now.
    public var laterChoices: [LaterChoice] { laterClock.laterChoices }

    var laterClock: MailClock { MailClock(now: laterNow?() ?? clock.now, calendar: clock.calendar) }

    /// 1–4 or a click: hides the mail until that time. It leaves the list at once (into Held back's Later group).
    public func chooseLater(_ n: Int) {
        guard choosingLater, (1...4).contains(n) else { return }
        hideLater(until: laterClock.later(n))
    }

    /// Pick… (5 or a click): opens the day-and-time picker over the chooser.
    public func beginPickLater() {
        guard choosingLater else { return }
        pickingLater = true
    }

    /// Where Pick…'s picker starts: tomorrow at 08:00.
    public var laterPickFrom: Date { laterClock.pickFrom }

    /// Pick…'s day and time. A time already gone is refused with a plain line, and the picker stays open.
    public func pickLater(_ date: Date) {
        guard choosingLater else { return }
        let until = Timestamp(date.timeIntervalSince1970)
        guard until > Timestamp(laterClock.now.timeIntervalSince1970) else { status = LaterChoice.pastLine; return }
        hideLater(until: until)
    }

    private func hideLater(until: Timestamp) {
        let target = laterTarget
        choosingLater = false
        pickingLater = false
        laterTarget = nil
        status = ""
        perform(.later(until: until), on: target)
    }

    /// W, or the Track pill: the follow-up chooser for the mail (`FollowUpCenter.begin`).
    public func beginTrack(for item: MailItem? = nil) {
        if let item, let row = rows.first(where: { $0.item?.id == item.id }) { selectedID = row.id }
        guard let target = item ?? current, let followUps else { return }
        cancelLater()
        followUps.begin(for: target)
    }

    /// Follow up from a due tracker: the reply opens with a polite chase in grey (Tab to use it). Never sent for you,
    /// and the "If no reply" switch is on, so sending it re-arms the tracker.
    public func startChase(_ item: MailItem, text: String) {
        startReply(item)
        guard var c = compose, c.itemID == item.id, c.isEditable else { return }
        if c.bodyEmpty { c.ghost = ReplyGhost(text: text, label: "Follow up") }
        c.trackIfNoReply = true
        compose = c
    }

    /// The composer's "If no reply" switch.
    public func toggleTrackIfNoReply() {
        guard var c = compose, c.isEditable else { return }
        c.trackIfNoReply.toggle()
        compose = c
    }

    /// The day the composer's switch would check: two working days from now ("Fri 11 Dec").
    public var trackDay: String {
        let cal = followUps?.calendar ?? clock.calendar
        let due = FollowUpTiming.composerDefault(now: laterClock.now, calendar: cal)
        return FollowUpText.day(Timestamp(due.timeIntervalSince1970), calendar: cal)
    }

    public func cancelLater() {
        choosingLater = false
        pickingLater = false
        laterTarget = nil
        status = ""
    }

    // MARK: Search

    public var isSearching: Bool { searchText != nil }
    /// Results heading: "Everything, newest first" for an empty query.
    public var searchHeading: String {
        let t = (searchText ?? "").trimmingCharacters(in: .whitespaces)
        if t.isEmpty { return MailSearch.everything }
        if searchCapped { return MailSearch.cappedHeading(searchResults.count) }
        return "\(searchResults.count) \(searchResults.count == 1 ? "result" : "results"), newest first"
    }
    public var searchCoverage: String { searchIndex == nil ? MailSearch.fixtureCoverage : MailSearch.coverage }

    /// ⌘F or `/`: shows the field and gives it the keyboard.
    public func beginSearch() {
        if searchText == nil { setSearch("") }
        searchFocusRequest += 1
        omni.focus()
    }

    public func setSearch(_ text: String) {
        searchText = text
        if omni.text != text, !ask.awaitingReply { omni.set(text) }
        let filter = accountFilter
        let items = filter.map { id in items.filter { MailAccountDirectory.matches($0.account, filterID: id) } } ?? items
        let index = searchIndex, pause = searchDebounce
        let typed = !text.trimmingCharacters(in: .whitespaces).isEmpty
        searchTask?.cancel()
        searchTask = Task { [weak self] in
            // Typing: wait for a pause before walking the store; a newer keystroke cancels this one.
            if index != nil, typed, pause > .zero { try? await Task.sleep(for: pause) }
            guard !Task.isCancelled else { return }
            let found = await MailSearch.run(text, items: items, index: index)
            guard !Task.isCancelled, let self else { return }
            let filteredItems = filter.map { id in found.items.filter { MailAccountDirectory.matches($0.account, filterID: id) } } ?? found.items
            let filteredIDs = Set(filteredItems.map(\.id))
            self.searchResults = filteredItems
            self.searchPlaces = filter == nil ? found.places : found.places.filter { filteredIDs.contains($0.key) }
            self.searchCapped = found.capped
            // The open result beyond the list follows the store (it was archived, or read, elsewhere).
            if let open = self.outsideOpen, let fresh = filteredItems.first(where: { $0.id == open.id }) { self.outsideOpen = fresh }
        }
        pending = searchTask
    }

    public func endSearch() {
        searchTask?.cancel()
        searchText = nil
        if !ask.awaitingReply { omni.set("") }
        searchResults = []
        searchPlaces = [:]
        searchCapped = false
        searchFocused = false
    }

    /// The bar's words read as a sentence (a long request, a brain-dump): the inbox shows again, unfiltered, while the
    /// words stay in the bar and the keyboard stays with them (Ask/OmnibarView.swift, `Omnibar.filters`).
    func releaseSearch() {
        guard searchText != nil else { return }
        let typing = searchFocused
        searchTask?.cancel()
        searchText = nil
        searchResults = []
        searchPlaces = [:]
        searchCapped = false
        searchFocused = typing
    }

    /// Opens a search result in the reader; the results stay. Mail beyond the list opens from the result itself.
    public func openResult(_ item: MailItem) {
        if let row = rows.first(where: { $0.item?.id == item.id }) { selectedID = row.id }
        if !items.contains(where: { $0.id == item.id }) { outsideOpen = item }
        open(item)
    }

    /// The badge for a result beyond the list ("Archived", "Sent", a folder, "Inbox"); nil for the list's own mail.
    public func searchPlace(_ item: MailItem) -> String? { searchPlaces[item.id] }

    // MARK: Quick feedback

    public struct FeedbackPrompt: Equatable, Sendable {
        public var itemID: Int64
        public var direction: FeedbackDirection
        public var scope: FeedbackScope
        /// `+` on held-back mail reads "Should have shown".
        public var held: Bool
        /// The chips in key order (bulk mail offers its list in place of the sender).
        public var choices: [FeedbackScope] = [.item, .sender, .kind]
        public var title: String { FeedbackCopy.title(direction, held: held) }
    }

    /// `+` or `-`: applies at once (this mail only, or the whole list for bulk mail), then offers the other scopes for a
    /// few seconds.
    public func giveFeedback(_ direction: FeedbackDirection, on target: MailItem? = nil, reader: Bool = false) {
        guard let item = target ?? current else { return }
        if taught != nil {
            teachMail(direction == .up ? .show : .holdBack, on: item, reader: reader)
            return
        }
        if let p = feedbackPrompt, p.itemID == item.id, p.direction == direction { return }
        let held = isHeld(item)
        let scope = FeedbackScope.initial(for: item)
        feedbackPrompt = FeedbackPrompt(itemID: item.id, direction: direction, scope: scope, held: held,
                                        choices: FeedbackScope.choices(for: item))
        status = FeedbackCopy.noted(direction, held: held, scope: scope)
        enqueueFeedback { sink in
            let r = try await sink.apply(direction, scope: scope, to: item)
            return [r]
        }
        armFeedbackTimer()
    }

    /// A Mail rule changed (once the bar closed): the list re-sorts through the store. Awaitable as `pending`.
    func taughtChanged() {
        let previous = pending
        let moved = taughtGeneration
        pending = Task { [weak self] in
            await previous?.value
            await self?.onFeedback()
            self?.settleTaught(through: moved)
        }
    }

    /// Show or Hold back (4 December 2026; `+`, `−`, the reader's pill, `…` → Always show… / Always hold back…): applies
    /// at once to the chip the table picks, then the bar asks "Which ones?". Keys act on the open mail, so its bar shows
    /// in the reader.
    public func teachMail(_ verb: MailVerb, on target: MailItem? = nil, reader: Bool? = nil) {
        guard let item = target ?? current else { return }
        guard let taught else { giveFeedback(verb == .show ? .up : .down, on: item); return }
        let inReader = reader ?? (openID == item.id)
        taught.teach(verb, on: taught.subject(for: item), anchor: Self.barAnchor(item.id, reader: inReader))
    }

    /// Done on the bar: in the reader, the mail it was taught on closes and the list (already re-sorted) takes the
    /// selection on to the next mail when that one has left it. In the list the re-sort already moved it.
    public func teachDone(anchor: String) {
        guard anchor.hasPrefix("mailreader:"), let id = Int64(anchor.dropFirst("mailreader:".count)), openID == id else { return }
        closeReader()
    }

    /// Where the bar shows: under the row in the list, or under the reader's actions.
    public static func barAnchor(_ id: Int64, reader: Bool) -> String { (reader ? "mailreader:" : "mail:") + String(id) }

    // MARK: Unsubscribe and block newsletters

    /// Best unsubscribe target for this mail (RFC 8058 one-click, List-Unsubscribe header, or HTML footer link).
    public func unsubscribeTarget(for item: MailItem) -> MailUnsubscribeTarget? {
        let info = unsubscribeInfo?(item.id)
        return MailUnsubscribe.resolve(headerURL: info?.url, oneClick: info?.oneClick ?? false, html: body(item))
    }

    /// Runs one-click unsubscribe (POST + archive) or opens the sender's unsubscribe page / mailto.
    public func unsubscribe(on item: MailItem) {
        guard let target = unsubscribeTarget(for: item) else {
            status = "No unsubscribe link found in this mail"
            return
        }
        switch target {
        case .oneClick(let url):
            let send = sendOneClickUnsubscribe
            status = "Unsubscribing from \(item.from)…"
            Task { [weak self] in
                let ok = await send(url)
                guard let self else { return }
                if ok {
                    if item.inbox { self.perform(.archive, on: item) }
                    self.status = "Unsubscribed from \(item.from) and archived"
                } else {
                    _ = self.openExternally(url)
                    self.status = "One-click failed — opened unsubscribe page for \(item.from)"
                }
            }
        case .web(let url):
            status = openExternally(url) ? "Opened unsubscribe page for \(item.from)" : "Could not open the unsubscribe link"
        case .mailto(let url):
            status = openExternally(url) ? "Opened unsubscribe email for \(item.from)" : "Could not open the unsubscribe email"
        }
    }

    /// Holds back newsletters/promotions from this sender while keeping order confirmations (`.receipt`) and parcel
    /// updates (`.delivery`), then archives this mail.
    public func blockNewsletters(on item: MailItem) {
        guard let taught else {
            if item.inbox { perform(.archive, on: item) }
            return
        }
        let subject = taught.subject(for: item)
        guard let targets = MailUnsubscribe.blockMarketingTargets(for: subject, category: item.category) else {
            teachMail(.holdBack, on: item, reader: openID == item.id)
            return
        }
        taught.teach(.holdBack, on: subject, anchor: Self.barAnchor(item.id, reader: openID == item.id), targets: targets)
        taught.done()
        if item.inbox { perform(.archive, on: item) }
        let kindWord = item.category == .promotion ? "Promotions" : "Newsletters"
        status = "\(kindWord) from \(item.from) blocked (orders and receipts kept) · ⌘Z to undo"
    }

    /// Blocks all future mail from this sender (permanent Hold back rule on the sender target) and archives this mail.
    public func blockSender(on item: MailItem) {
        guard let taught else {
            if item.inbox { perform(.archive, on: item) }
            return
        }
        let subject = taught.subject(for: item)
        let senderTargets = subject.targets.filter { $0.kind == .sender }
        if !senderTargets.isEmpty {
            taught.teach(.holdBack, on: subject, anchor: Self.barAnchor(item.id, reader: openID == item.id), targets: senderTargets)
            taught.done()
        } else {
            teachMail(.holdBack, on: item, reader: openID == item.id)
        }
        if item.inbox { perform(.archive, on: item) }
        status = "Blocked \(item.from) · future mail will be held back · ⌘Z to undo"
    }

    /// 1 just this · 2 this sender · 3 this kind. Replaces the feedback just given with the wider one.
    public func chooseFeedbackScope(_ scope: FeedbackScope) {
        guard let p = feedbackPrompt, let item = items.first(where: { $0.id == p.itemID }) ?? searchResults.first(where: { $0.id == p.itemID })
        else { feedbackPrompt = nil; return }
        feedbackTimer?.cancel()
        feedbackPrompt = nil
        status = FeedbackCopy.noted(p.direction, held: p.held, scope: scope)
        guard scope != p.scope else { return }
        enqueueFeedback { [weak self] sink in
            if let last = await self?.popFeedback(for: item.id) { try await sink.undo(last) }
            return [try await sink.apply(p.direction, scope: scope, to: item)]
        }
    }

    /// Changes the category chip for one mail or always for its sender, persisting via `teach_category`.
    public func setCategory(_ choice: MailCategoryChoice?, scope: CategoryOverrideScope, for item: MailItem) {
        let senderKey = StoreMailFeedback.normalisedSender(item)
        if let choice {
            for i in items.indices {
                let matches = scope == .sender
                    ? StoreMailFeedback.normalisedSender(items[i]) == senderKey
                    : items[i].id == item.id
                if matches {
                    items[i].category = choice.category
                    items[i].kind = choice.kind
                    insights[items[i].id]?.chip = nil
                }
            }
            let target = scope == .sender ? item.from : "this mail"
            status = "Category set to \(choice.chipLabel) for \(target)"
        } else {
            status = "Category reset to automatic"
        }
        enqueueFeedback { sink in
            try await sink.setCategory(choice, scope: scope, for: item)
            return []
        }
    }

    public func dismissFeedbackPrompt() {
        feedbackTimer?.cancel()
        feedbackPrompt = nil
    }

    /// ⌘Z: takes back the last feedback (or drag-sort move).
    public func undoFeedback() {
        if case .dragSort = lastBulk { undoBulk(); return }
        if let taught, taught.canUndo { taught.undo(); return }
        feedbackTimer?.cancel()
        feedbackPrompt = nil
        status = "Undoing…"
        enqueueFeedback { [weak self] sink in
            guard let last = await self?.popFeedback(for: nil) else {
                await MainActor.run { self?.status = "No feedback to undo" }
                return []
            }
            try await sink.undo(last)
            await MainActor.run { self?.status = "Feedback taken back" }
            return []
        }
    }

    /// Whether there is feedback ⌘Z can take back.
    public var canUndoFeedback: Bool { !feedbackHistory.isEmpty }

    private func popFeedback(for id: Int64?) -> FeedbackReceipt? {
        guard let last = feedbackHistory.last, id == nil || last.itemID == id else { return nil }
        return feedbackHistory.removeLast()
    }

    private func enqueueFeedback(_ body: @escaping @Sendable (any MailFeedbackSink) async throws -> [FeedbackReceipt]) {
        let previous = feedbackChain
        let sink = feedbackSink
        let task = Task { [weak self] in
            await previous?.value
            do {
                let receipts = try await body(sink)
                self?.feedbackHistory.append(contentsOf: receipts)
            } catch {
                self?.status = "That feedback was not saved."
            }
            await self?.onFeedback()
        }
        feedbackChain = task
        pending = task
    }

    private func armFeedbackTimer() {
        feedbackTimer?.cancel()
        let seconds = feedbackChipSeconds
        feedbackTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.feedbackPrompt = nil      // stays "just this"
        }
    }

    // MARK: Why here

    /// Click on the violet why line, or `I`: the signals behind the mail's place.
    public func showWhy(_ target: MailItem? = nil, inReader: Bool? = nil) {
        guard let item = target ?? current else { return }
        if whyItemID == item.id { closeWhy(); return }
        whyInReader = inReader ?? (openID == item.id)
        whyItemID = item.id
        whySignals = WhySignals.signals(for: item, reasons: [])
        let reasons = reasons
        Task { [weak self] in
            let r = await reasons(item)
            guard self?.whyItemID == item.id, !r.isEmpty else { return }
            self?.whySignals = WhySignals.signals(for: item, reasons: r)
        }
    }

    public func closeWhy() {
        whyItemID = nil
        whyInReader = false
        whySignals = []
    }

    // MARK: Keyboard

    /// Handles a key for the Mail tab. Returns false when the key is not Mail's, so the shell can use it.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if searchFocused {
            // Typing a search: letters belong to the field. ↑/↓ step through results; Esc leaves search; Return opens.
            switch key {
            case .escape: endSearch(); return true
            case .down: move(1); return true
            case .up: move(-1); return true
            case .enter:
                if !ask.isWorking { omni.submit() }
                return true
            default: return false
            }
        }
        if let p = feedbackPrompt, case .char(let c) = key, let n = Int(String(c)), p.choices.indices.contains(n - 1) {
            chooseFeedbackScope(p.choices[n - 1])
            return true
        }
        if case .char(let ch) = key, ch == "z" || ch == "Z", pendingSend?.phase == .waiting {
            undoSend()                                                  // Z while "Sending… Undo" shows: undo the send
            return true
        }
        if case .char(let ch) = key, ch == "z" || ch == "Z", pendingSend?.canUndoArchive == true {
            undoSentArchive()
            return true
        }
        if editorFocused || compose?.confirmingDiscard == true {
            // Typing a reply: letters belong to the editor. Esc closes the box (asking first when it has text), not the reader.
            if key == .escape { cancelReply(); return true }
            return false
        }
        if choosingLater {
            if pickingLater {
                if key == .escape { pickingLater = false; return true }
                return false        // the picker has the keyboard
            }
            if case .char(let c) = key, let n = Int(String(c)), (1...4).contains(n) { chooseLater(n) }
            else if case .char("5") = key { beginPickLater() }
            else { cancelLater() }
            return true
        }
        if handleBulkKey(key) { return true }        // Held back group: E Archive all, H Hide (HeldBulk.swift)
        switch key {
        case .down, .char("j"): move(1)
        case .up, .char("k"): move(-1)
        case .enter, .char("o"): activate()
        case .char(" "): return togglePeek()
        case .right: if let g = selectedRow?.group { toggleGroup(g.cat, open: true) } else { return false }
        case .left: if let g = selectedRow?.group { toggleGroup(g.cat, open: false) } else { return false }
        case .escape:
            if ask.hasResult { ask.clear() }
            else if webPage != nil { closeWebPage() }                        // the in-app page first: back to the mail
            else if whyItemID != nil { closeWhy() }
            else if feedbackPrompt != nil { dismissFeedbackPrompt() }
            else if peekID != nil { peekID = nil }
            else if isReading && layout == .single { closeReader() }     // Back; two panes keep the reader
            else if isSearching { endSearch() }
            else { return false }
        case .char("+"), .char("="): if taught != nil { teachMail(.show) } else { giveFeedback(.up) }
        case .char("-"): if taught != nil { teachMail(.holdBack) } else { giveFeedback(.down) }
        case .char("i"): showWhy()
        case .char("/"): beginSearch()
        case .char("z"): undo()
        case .char("l"): beginLater()
        case .char("w"):
            guard followUps != nil, current != nil else { return false }
            beginTrack()
        case .char("q"), .char("Q"):
            guard let item = current, let saveForLater else { return false }
            saveForLater(item)
        case .char("*"):
            guard let item = current, let toggleFavourite else { return false }
            toggleFavourite(item)
        case .char("r"): perform(.reply)
        case .char("R"): if let item = current { startReply(item, all: true) }
        case .char("F"): if let item = current { startForward(item) } else { return false }
        case .char("e"): perform(.archive)
        case .char("p"): perform(.pin)
        case .char("m"): perform(.markRead)
        case .char("."): toggleOverflow()
        default: return false
        }
        return true
    }

    /// Most useful first: a narrow window drops hints from the end (StatusBar).
    public static let keyHints: [(String, String)] = FooterHints.mailList
}

/// The mailbox's answer to one action, handed from the action chain to `performConfirmed`. Main actor only.
@MainActor final class ActionAnswer {
    var result: Result<MailActionOutcome, MailActionError>?
}

/// Bulk archive result handed out of a chained task for multi-message Send & archive. Main actor only.
@MainActor final class BulkArchiveBox {
    var outcome: BulkArchiveOutcome?
}
