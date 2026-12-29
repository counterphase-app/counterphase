// Share… (⇧S; Marc, 3 December 2026): "Opens directly in a new mail all formatted with a link and prompt for custom
// message to be drafted by AI", with favourite people so "share to laura" puts the right address on the To line.
//
// The sheet's state. Safety rules, all enforced here:
//   - nothing is sent until the reader presses Send (⌘↩); drafting, resolving and every toggle only change this model;
//   - the To line shows the exact resolved addresses; a name that matches several people asks, a name that matches no
//     one says so, and Send waits until every name is settled and the field holds no unchecked text;
//   - a shared mail goes by reference (title, sender, date, gist); its text only with "Include the email's text".
//
// The app supplies `ShareServices` (Runtime/RuntimeShare.swift); tests pass fakes.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseModels

/// An account that can send (it has an SMTP route).
public struct ShareAccount: Sendable, Hashable, Identifiable {
    public var id: String
    public var address: String
    public init(id: String, address: String) { self.id = id; self.address = address }
}

/// The item ready for the sheet, and what the note model may read.
public struct SharePrepared: Sendable, Hashable {
    public var item: ShareItem
    /// The start of the item's text for the note and the gist ("" when there is none).
    public var excerpt: String
    /// Why AI may not use this item (Telegram), or nil.
    public var aiBlocked: String?
    public init(item: ShareItem, excerpt: String = "", aiBlocked: String? = nil) {
        self.item = item; self.excerpt = excerpt; self.aiBlocked = aiBlocked
    }
}

/// What leaves on Send.
public struct ShareOutgoing: Sendable, Hashable {
    public var accountID: String
    public var request: ShareRequestBody
}

/// The message as the mailbox writer takes it (kept free of CounterphaseMail so tests need no mail stack).
public struct ShareRequestBody: Sendable, Hashable {
    public var to: [String]
    public var cc: [String]
    public var bcc: [String]
    public var subject: String
    public var plain: String
    public var html: String
}

public enum ShareContactsAccess: Sendable, Equatable { case granted, notAsked, denied }

public protocol ShareServices: Sendable {
    /// Accounts that can send, the default first.
    func accounts() async -> [ShareAccount]
    func favourites() async -> [FavouritePerson]
    func resolver() async -> RecipientResolver
    func prepare(_ subject: KnowledgeSubject) async -> SharePrepared
    /// The owner's style card for the note ("" when none was learned).
    func styleCard() async -> String
    func signature() async -> String
    func writeNote(_ input: ShareNoteInput) async -> ShareNoteResult
    /// The model's reading of a sentence on the To line; nil when no model or no answer.
    func parsePhrase(_ text: String) async -> SharePhrase.Parsed?
    /// Sends once. Returns the line to show ("Sent · a copy is in Sent"). Throws `ShareSendError`.
    func send(_ outgoing: ShareOutgoing, session: String) async throws -> String
    func addFavourite(_ person: FavouritePerson) async throws
    func contactsAccess() async -> ShareContactsAccess
    func requestContactsAccess() async -> Bool
    /// Remembers the account last used to share.
    func rememberAccount(_ id: String) async
}

/// A send that did not go, or may have gone, in words the sheet can show.
public struct ShareSendError: Error, Sendable, Equatable {
    public var message: String
    /// The connection dropped after the message started to go: it may have been delivered. Never sent again.
    public var uncertain: Bool
    public init(_ message: String, uncertain: Bool = false) { self.message = message; self.uncertain = uncertain }
}

@MainActor @Observable
public final class ShareModel: Identifiable {
    public enum Phase: Equatable, Sendable {
        case editing
        case sending
        case sent(String)
        case failed(String)
        /// It may have gone; this sheet never sends it again.
        case uncertain(String)
    }

    public enum NoteState: Equatable, Sendable {
        case idle
        case writing
        case unavailable
        case blocked(String)
        case failed(String)
    }

    /// A name that matches several people.
    public struct Ambiguity: Equatable, Sendable, Identifiable {
        public var query: String
        public var candidates: [ShareCandidate]
        public var id: String { query }
    }

    public let id = UUID()
    public let subject: KnowledgeSubject
    /// One per sheet: a session whose send was uncertain can never send again.
    public let session = UUID().uuidString.lowercased()
    let services: any ShareServices

    public var item: ShareItem
    public private(set) var excerpt = ""
    public private(set) var aiBlocked: String?
    public var toText = ""
    public private(set) var recipients: [ShareCandidate] = []
    public private(set) var ambiguities: [Ambiguity] = []
    public private(set) var notFound: [String] = []
    public private(set) var resolving = false
    public var note = "" { didSet { if !settingNote { noteEdited = true } } }
    public private(set) var noteEdited = false
    public private(set) var noteState = NoteState.idle
    /// What the reader asked the note to say (from the To line, or the Regenerate box).
    public var instruction = ""
    public var includeKeyPoints = false
    public var includeMailText = false
    public private(set) var accounts: [ShareAccount] = []
    public var accountID: String?
    public private(set) var favourites: [FavouritePerson] = []
    public private(set) var contacts = ShareContactsAccess.notAsked
    public private(set) var signature = ""
    /// "Open in composer": subject, Cc and Bcc, a taller note and the whole message.
    public var expanded = false
    public var subjectLine: String
    public var ccText = ""
    public var bccText = ""
    public private(set) var phase = Phase.editing
    /// After a send: recipients who are not favourites yet, offered "Add to favourites".
    public private(set) var favouriteOffers: [ShareCandidate] = []
    public private(set) var addedFavourites: Set<String> = []
    public private(set) var loaded = false

    @ObservationIgnored private var settingNote = false
    @ObservationIgnored private var noteRun = 0
    @ObservationIgnored private var styleCard = ""
    /// Recipients the last note was written for: a note is rewritten once the To line names someone new.
    @ObservationIgnored private var notedFor: [String] = []

    public init(subject: KnowledgeSubject, services: any ShareServices) {
        self.subject = subject
        self.services = services
        item = ShareItem(kind: subject.kind == .mail ? .mail : .article, title: subject.title, source: subject.sourceLine, link: subject.url,
                         date: subject.date)
        subjectLine = subject.title
    }

    // MARK: Loading

    /// Accounts, favourites and the item, then the first note. Called once when the sheet opens.
    public func start() async {
        guard !loaded else { return }
        loaded = true
        accounts = await services.accounts()
        accountID = accountID ?? accounts.first?.id
        favourites = await services.favourites()
        contacts = await services.contactsAccess()
        signature = await services.signature()
        styleCard = await services.styleCard()
        let prepared = await services.prepare(subject)
        item = prepared.item
        excerpt = prepared.excerpt
        aiBlocked = prepared.aiBlocked
        if item.title.isEmpty { item.title = subject.title }
        subjectLine = item.title
        await writeNote()
    }

    // MARK: Recipients

    /// Reads the To field: "laura", "send this to Laura and Sam", "sam@example.test". Plain parser first; the model
    /// only when it found no one in a sentence. Each name is resolved and shown; nothing is guessed.
    public func commitTo() async {
        let text = toText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, phase == .editing else { return }
        resolving = true
        defer { resolving = false }
        var parsed = SharePhrase.parse(text)
        if parsed.names.isEmpty, SharePhrase.looksLikeSentence(text), let read = await services.parsePhrase(text) { parsed = read }
        guard !parsed.names.isEmpty else {
            notFound = unique(notFound + [text])
            toText = ""
            return
        }
        let resolver = await services.resolver()
        let results = await resolver.resolve(all: parsed.names)
        apply(results)
        toText = ""
        if let i = parsed.instruction, !i.isEmpty {
            instruction = i
            noteEdited = false
        }
        await rewriteForRecipientsIfNeeded()
    }

    func apply(_ results: [ShareResolution]) {
        for r in results {
            switch r {
            case .resolved(let c): add(c)
            case .ambiguous(let q, let list):
                ambiguities.removeAll { $0.query == q }
                ambiguities.append(Ambiguity(query: q, candidates: list))
            case .notFound(let q): notFound = unique(notFound + [q])
            }
        }
    }

    /// Picks one person for a name that matched several.
    public func pick(_ c: ShareCandidate, for query: String) async {
        ambiguities.removeAll { $0.query == query }
        add(c)
        await rewriteForRecipientsIfNeeded()
    }

    /// A favourite's quick-pick chip.
    public func addFavourite(_ f: FavouritePerson) async {
        add(f.candidate)
        await rewriteForRecipientsIfNeeded()
    }

    public func remove(_ c: ShareCandidate) { recipients.removeAll { $0.address == c.address } }
    public func dismissNotFound(_ q: String) { notFound.removeAll { $0 == q } }
    public func dismissAmbiguity(_ q: String) { ambiguities.removeAll { $0.query == q } }

    private func add(_ c: ShareCandidate) {
        guard !recipients.contains(where: { $0.address == c.address }) else { return }
        recipients.append(c)
        notFound.removeAll { NameMatch.fold($0) == NameMatch.fold(c.name) || $0.lowercased() == c.address }
    }

    private func unique(_ list: [String]) -> [String] {
        var seen = Set<String>()
        return list.filter { seen.insert(NameMatch.fold($0)).inserted }
    }

    /// Contacts are read only after the system permission; this asks once, on the reader's click.
    public func allowContacts() async {
        let granted = await services.requestContactsAccess()
        contacts = granted ? .granted : .denied
        guard granted, !notFound.isEmpty else { return }
        let retry = notFound
        notFound = []
        let resolver = await services.resolver()
        apply(await resolver.resolve(all: retry))
        await rewriteForRecipientsIfNeeded()
    }

    // MARK: The note

    /// Writes the note (and the gist when none is known). Regenerate calls this again; a later answer replaces an
    /// earlier one, and an answer that arrives after the reader typed in the note is dropped.
    public func writeNote() async {
        if let aiBlocked { noteState = .blocked(aiBlocked); return }
        noteRun += 1
        let run = noteRun
        let editedBefore = noteEdited
        noteState = .writing
        let input = noteInput()
        notedFor = recipients.map(\.address)
        let result = await services.writeNote(input)
        guard run == noteRun else { return }
        switch result {
        case .note(let text, let gist):
            if noteEdited && !editedBefore { noteState = .idle; return }   // the reader started typing meanwhile
            setNote(text)
            if item.gist.isEmpty, !gist.isEmpty { item.gist = gist }
            noteState = .idle
        case .unavailable: noteState = .unavailable
        case .refused: noteState = .failed("The model declined; write your own note")
        case .failed(let why): noteState = .failed(why)
        }
    }

    public func regenerate() async {
        noteEdited = false
        await writeNote()
    }

    func noteInput() -> ShareNoteInput {
        let favouritesByAddress = Dictionary(favourites.map { ($0.address.lowercased(), $0) }, uniquingKeysWith: { a, _ in a })
        return ShareNoteInput(title: item.title, source: item.source, gist: item.gist, excerpt: excerpt,
                              recipients: recipients.compactMap(\.firstName),
                              relationships: recipients.compactMap { r in
                                  guard let f = favouritesByAddress[r.address], !f.note.isEmpty, let first = r.firstName else { return nil }
                                  return first + ": " + f.note
                              },
                              styleCard: styleCard, instruction: instruction)
    }

    /// The first note was written before anyone was named: once someone is, it is rewritten for them, unless the
    /// reader has touched it.
    private func rewriteForRecipientsIfNeeded() async {
        let now = recipients.map(\.address)
        guard !noteEdited, aiBlocked == nil, now != notedFor, !now.isEmpty, noteState != .unavailable else { return }
        await writeNote()
    }

    private func setNote(_ s: String) {
        settingNote = true
        note = s
        settingNote = false
        noteEdited = false
    }

    // MARK: The message

    public var options: ShareOptions { ShareOptions(includeKeyPoints: includeKeyPoints, includeMailText: includeMailText) }

    /// The email exactly as Send would build it.
    public var email: ShareEmail {
        var e = ShareEmailBuilder.build(note: note, item: item, options: options, signature: signature)
        let s = subjectLine.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { e.subject = s }
        return e
    }

    public var ccAddresses: [String] { Self.addresses(ccText) }
    public var bccAddresses: [String] { Self.addresses(bccText) }

    static func addresses(_ s: String) -> [String] {
        s.split(whereSeparator: { $0 == "," || $0 == ";" || $0 == " " || $0 == "\n" }).map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "<>")) }
            .filter { !$0.isEmpty }
    }

    /// Why Send is not available yet, or nil when it is.
    public var sendBlocker: String? {
        if phase != .editing { return "Already sent from this window" }
        if accountID == nil { return "Add a mail account that can send (iCloud, Gmail or Outlook)" }
        if !toText.trimmingCharacters(in: .whitespaces).isEmpty { return "Press Return to check who this goes to" }
        if !ambiguities.isEmpty { return "Choose who \"\(ambiguities[0].query)\" is" }
        if !notFound.isEmpty { return "No address for \"\(notFound[0])\"" }
        if recipients.isEmpty { return "Add who it goes to" }
        if !(ccAddresses + bccAddresses).allSatisfy(ShareAddress.isAddress) { return "Check the Cc and Bcc addresses" }
        if noteState == .writing { return "Wait for the note, or type your own" }
        return nil
    }

    public var canSend: Bool { sendBlocker == nil }

    /// Send (⌘↩): the only path by which anything leaves. Once.
    public func send() async {
        guard canSend, let accountID else { return }
        let e = email
        phase = .sending
        let outgoing = ShareOutgoing(accountID: accountID, request: ShareRequestBody(
            to: recipients.map(\.address), cc: ccAddresses, bcc: bccAddresses, subject: e.subject, plain: e.plain, html: e.html))
        do {
            let line = try await services.send(outgoing, session: session)
            phase = .sent(line)
            await services.rememberAccount(accountID)
            let known = Set(favourites.map { $0.address.lowercased() })
            favouriteOffers = recipients.filter { !known.contains($0.address) }
        } catch let e as ShareSendError {
            phase = e.uncertain ? .uncertain(e.message) : .failed(e.message)
        } catch {
            phase = .failed("That did not send; nothing left this Mac.")
        }
    }

    /// After a failed (certainly not sent) attempt: back to editing. An uncertain send never comes back.
    public func editAgain() {
        if case .failed = phase { phase = .editing }
    }

    /// "Add to favourites" for someone just shared with.
    public func saveFavourite(_ c: ShareCandidate, name: String) async -> Bool {
        let person = FavouritePerson(name: name.isEmpty ? (c.name.isEmpty ? c.address : c.name) : name, address: c.address)
        do {
            try await services.addFavourite(person)
            addedFavourites.insert(c.address)
            favourites = await services.favourites()
            return true
        } catch {
            return false
        }
    }
}
