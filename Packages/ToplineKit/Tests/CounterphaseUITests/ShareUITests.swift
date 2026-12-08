// Share… (⇧S; 3 December 2026): the sheet's model with fake services, the note and To-line engines with a fake model,
// the shell's key and verbs, Settings' favourite people, and an offscreen render. No windows, no network, no mail
// sent. Synthetic people only (Sam Reader, Alex Example; example.test).

import SwiftUI
import AppKit
import Testing
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineAI
import ToplineCore
@testable import CounterphaseUI

/// Records every call; sends only when `send` is called.
final class FakeShareServices: ShareServices, @unchecked Sendable {
    private let lock = NSLock()
    private var _sent: [ShareOutgoing] = []
    private var _notes: [ShareNoteInput] = []
    private var _favs: [FavouritePerson]
    var contactPeople: [ShareCandidate] = []
    var correspondentPeople: [ShareCandidate] = []
    var noteText = "Thought you'd like this, especially the bit about bulges."
    var gist = "How the moon pulls the sea."
    var phrase: SharePhrase.Parsed?
    var failSend: ShareSendError?
    var access = ShareContactsAccess.notAsked
    var mailText: String? = "Private body line"

    init(favourites: [FavouritePerson] = [FavouritePerson(id: 1, name: "Sam Reader", aliases: ["Sammy"], address: "sam@example.test", note: "my brother")]) {
        _favs = favourites
    }

    var sent: [ShareOutgoing] { lock.withLock { _sent } }
    var notes: [ShareNoteInput] { lock.withLock { _notes } }

    func accounts() async -> [ShareAccount] { [ShareAccount(id: "acct", address: "reader@example.test")] }
    func favourites() async -> [FavouritePerson] { lock.withLock { _favs } }
    func resolver() async -> RecipientResolver {
        RecipientResolver(favourites: await favourites(), contacts: access == .granted ? Contacts(people: contactPeople) : nil,
                          correspondents: Correspondents(people: correspondentPeople), isMe: { $0 == "reader@example.test" })
    }
    func prepare(_ subject: KnowledgeSubject) async -> SharePrepared {
        let kind: ShareItem.Kind = subject.kind == .mail ? .mail : .article
        return SharePrepared(item: ShareItem(kind: kind, title: subject.title, source: subject.sourceLine, link: subject.url, date: subject.date,
                                             keyPoints: ["Two bulges"], mailText: kind == .mail ? mailText : nil),
                             excerpt: "Tides rise twice a day.", aiBlocked: subject.aiBlocked)
    }
    func styleCard() async -> String { "Short and warm. British spelling." }
    func signature() async -> String { "Robin" }
    func writeNote(_ input: ShareNoteInput) async -> ShareNoteResult {
        lock.withLock { _notes.append(input) }
        return .note(noteText, gist: gist)
    }
    func parsePhrase(_ text: String) async -> SharePhrase.Parsed? { phrase }
    func send(_ outgoing: ShareOutgoing, session: String) async throws -> String {
        if let failSend { throw failSend }
        lock.withLock { _sent.append(outgoing) }
        return "Sent · a copy is in Sent"
    }
    func addFavourite(_ person: FavouritePerson) async throws {
        lock.withLock { _favs.append(FavouritePerson(id: Int64(_favs.count + 1), name: person.name, address: person.address)) }
    }
    func contactsAccess() async -> ShareContactsAccess { access }
    func requestContactsAccess() async -> Bool { access = .granted; return true }
    func rememberAccount(_ id: String) async {}

    struct Contacts: ShareContactsLookup {
        var people: [ShareCandidate]
        func people(matching name: String) async -> [ShareCandidate] { people }
    }
    struct Correspondents: ShareCorrespondentLookup {
        var people: [ShareCandidate]
        func people(matching name: String) async -> [ShareCandidate] { people }
    }
}

@MainActor
@Suite struct ShareModelTests {
    static let article = KnowledgeSubject(key: "feed:1:2", kind: .feed, title: "Why tides turn", author: "Rowan Vale", publication: "The Tide Letter",
                                          url: URL(string: "https://letters.example.test/tides"), date: Date(timeIntervalSince1970: 1_796_000_000))
    static let mail = KnowledgeSubject(key: "m1@example.test", kind: .mail, title: "Harbour plans", author: "Alex Example",
                                       address: "alex@example.test", date: Date(timeIntervalSince1970: 1_796_000_000), mailID: 1)

    @Test func nothingIsSubmittedWithoutSend() async {
        let f = FakeShareServices()
        let m = ShareModel(subject: Self.article, services: f)
        await m.start()
        #expect(m.note == f.noteText && m.item.gist == f.gist && !m.noteEdited)
        m.toText = "send this to Sammy and tell him it's the bulges"
        await m.commitTo()
        #expect(m.recipients.map(\.address) == ["sam@example.test"])
        #expect(m.instruction == "tell him it's the bulges")
        #expect(f.notes.last?.recipients == ["Sam"] && f.notes.last?.instruction == "tell him it's the bulges", "rewritten for Sam")
        await m.regenerate()
        m.includeKeyPoints = true
        m.expanded = true
        m.subjectLine = "For you: tides"
        #expect(f.sent.isEmpty, "drafting, resolving and every toggle send nothing")
        #expect(m.canSend)

        await m.send()
        #expect(f.sent.count == 1)
        let out = f.sent[0]
        #expect(out.accountID == "acct" && out.request.to == ["sam@example.test"] && out.request.subject == "For you: tides")
        #expect(out.request.plain.contains("https://letters.example.test/tides") && out.request.plain.contains(f.gist))
        #expect(out.request.plain.contains("- Two bulges") && out.request.html.contains("<li>Two bulges</li>"))
        #expect(m.phase == .sent("Sent · a copy is in Sent"))
        await m.send()
        #expect(f.sent.count == 1, "a sent sheet never sends again")
    }

    @Test func sendWaitsUntilEveryNameIsSettled() async {
        let f = FakeShareServices(favourites: [])
        f.correspondentPeople = [ShareCandidate(name: "Alex Example", address: "alex@example.test", origin: .correspondent),
                                 ShareCandidate(name: "Alex Other", address: "alex.o@example.test", origin: .correspondent)]
        let m = ShareModel(subject: Self.article, services: f)
        await m.start()
        m.toText = "alex"
        #expect(m.sendBlocker == "Press Return to check who this goes to")
        await m.commitTo()
        #expect(m.ambiguities.first?.candidates.count == 2 && m.recipients.isEmpty)
        #expect(!m.canSend)
        await m.send()
        #expect(f.sent.isEmpty)
        await m.pick(m.ambiguities[0].candidates[1], for: "alex")
        #expect(m.recipients.map(\.display) == ["Alex Other · alex.o@example.test"])

        m.toText = "Morgan"
        await m.commitTo()
        #expect(m.notFound == ["Morgan"] && !m.canSend, "a name nobody matches blocks Send")
        m.dismissNotFound("Morgan")
        #expect(m.canSend)
    }

    @Test func contactsOnlyAfterPermission() async {
        let f = FakeShareServices(favourites: [])
        f.contactPeople = [ShareCandidate(name: "Morgan Test", address: "morgan@example.test", origin: .contacts)]
        let m = ShareModel(subject: Self.article, services: f)
        await m.start()
        m.toText = "Morgan"
        await m.commitTo()
        #expect(m.notFound == ["Morgan"], "Contacts are not read before access is granted")
        await m.allowContacts()
        #expect(m.recipients.map(\.address) == ["morgan@example.test"] && m.notFound.isEmpty)
    }

    @Test func aMailGoesWithoutItsTextByDefault() async {
        let f = FakeShareServices()
        let m = ShareModel(subject: Self.mail, services: f)
        await m.start()
        await m.addFavourite((await f.favourites())[0])
        #expect(!m.includeMailText)
        await m.send()
        #expect(!(f.sent.first?.request.plain.contains("Private body line") ?? true) && !(f.sent.first?.request.html.contains("Private body line") ?? true))

        let opted = ShareModel(subject: Self.mail, services: f)
        await opted.start()
        await opted.addFavourite((await f.favourites())[0])
        opted.includeMailText = true
        await opted.send()
        #expect(f.sent.last?.request.plain.contains("> Private body line") == true)
    }

    @Test func theReaderOwnsAnEditedNote() async {
        let f = FakeShareServices()
        let m = ShareModel(subject: Self.article, services: f)
        await m.start()
        m.note = "My own words."
        #expect(m.noteEdited)
        let before = f.notes.count
        await m.addFavourite((await f.favourites())[0])
        #expect(f.notes.count == before && m.note == "My own words.", "an edited note is not rewritten for the recipients")
        await m.regenerate()
        #expect(m.note == f.noteText)
    }

    @Test func blockedSourcesGetNoModelAndFailuresCanBeEdited() async {
        var s = Self.article
        s.aiBlocked = "Not summarised: Telegram's terms"
        let f = FakeShareServices()
        let m = ShareModel(subject: s, services: f)
        await m.start()
        #expect(f.notes.isEmpty && m.noteState == .blocked("Not summarised: Telegram's terms"))

        f.failSend = ShareSendError("Sending was refused. Nothing was sent.")
        let n = ShareModel(subject: Self.article, services: f)
        await n.start()
        await n.addFavourite((await f.favourites())[0])
        await n.send()
        #expect(n.phase == .failed("Sending was refused. Nothing was sent."))
        n.editAgain()
        #expect(n.phase == .editing)

        f.failSend = ShareSendError("It may have gone.", uncertain: true)
        await n.send()
        #expect(n.phase == .uncertain("It may have gone."))
        n.editAgain()
        #expect(n.phase == .uncertain("It may have gone."), "an uncertain send never comes back to Send")
    }

    @Test func addToFavouritesAfterSharingWithSomeoneNew() async {
        let f = FakeShareServices()
        let m = ShareModel(subject: Self.article, services: f)
        await m.start()
        m.toText = "new.person@example.test, Sam"
        await m.commitTo()
        await m.send()
        #expect(m.favouriteOffers.map(\.address) == ["new.person@example.test"], "Sam is already a favourite")
        #expect(await m.saveFavourite(m.favouriteOffers[0], name: "New Person"))
        #expect(m.addedFavourites.contains("new.person@example.test"))
        #expect((await f.favourites()).contains { $0.name == "New Person" })
    }

    @Test func theModelReadsASentenceOnlyWhenTheParserFindsNoOne() async {
        let f = FakeShareServices()
        f.phrase = SharePhrase.Parsed(names: ["Sammy"], instruction: nil)
        let m = ShareModel(subject: Self.article, services: f)
        await m.start()
        m.toText = "share to Alex"
        await m.commitTo()
        #expect(m.notFound == ["Alex"], "the parser found a name, so the model was not asked")
        m.toText = "this one is for my brother please"
        await m.commitTo()
        #expect(m.recipients.map(\.address) == ["sam@example.test"], "the model's reading, resolved and shown")
    }
}

// MARK: - Engines with a fake model

private final class ShareFakeModel: ModelProvider, @unchecked Sendable {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let answer: String
    private let lock = NSLock()
    private var _requests: [ModelRequest] = []
    var requests: [ModelRequest] { lock.withLock { _requests } }
    init(_ answer: String) { self.answer = answer }
    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        lock.withLock { _requests.append(request) }
        return ModelResponse(text: answer, stopReason: .endTurn, usage: TokenUsage(inputTokens: 40, outputTokens: 20), model: "fake-local")
    }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

@Suite struct ShareEngineTests {
    @Test func theNoteEngineSendsTheStyleCardAndKeepsItShort() async throws {
        let fake = ShareFakeModel(#"{"note":"Hi Sam, thought you'd like this. The bit about bulges is great. Also this. And this.","gist":"Tides, explained."}"#)
        let model = try ConfiguredModel(route: .llamaCpp(model: "fake"), provider: fake, consent: nil)
        let engine = ShareNoteEngine(model: model, database: nil)
        let r = await engine.write(ShareNoteInput(title: "Why tides turn", recipients: ["Sam"], styleCard: "Short and warm. Cheers as sign-off."))
        #expect(r == .note("Thought you'd like this. The bit about bulges is great.", gist: "Tides, explained."))
        let request = try #require(fake.requests.first)
        #expect(request.messages.first?.text.contains("Short and warm. Cheers as sign-off.") == true)
        #expect(request.system?.contains("one or two short sentences") == true && request.maxTokens <= 600)
    }

    @Test func thePhraseEngineNeverInventsPeople() async throws {
        let fake = ShareFakeModel(#"{"recipients":["Sam","Robin Ghost"],"note":"the bulges"}"#)
        let model = try ConfiguredModel(route: .llamaCpp(model: "fake"), provider: fake, consent: nil)
        let parsed = await SharePhraseEngine(model: model, database: nil).parse("could you get this over to Sam about the bulges")
        #expect(parsed?.names == ["Sam"] && parsed?.instruction == "the bulges")
    }
}

// MARK: - Shell, verbs, settings, render

@MainActor
@Suite struct ShareShellTests {
    @Test func shiftSSharesAndSStillSummarises() {
        let shell = ShellModel.fixtures(tab: .mail)
        shell.knowledge.services = MemoryKnowledgeServices()
        shell.knowledge.platform = .inert
        let first = shell.mail.rows.first { $0.item != nil }!
        shell.mail.select(first.id)
        #expect(!shell.handle(.char("S")) || shell.sharing == nil, "without share services ⇧S does nothing")
        #expect(shell.knowledge.panel == nil, "⇧S no longer summarises")

        shell.shareServices = FakeShareServices()
        #expect(shell.handle(.char("S")))
        #expect(shell.sharing?.subject.mailID == first.item!.id)
        shell.closeShare()
        #expect(shell.handle(.char("s")) && shell.knowledge.panel != nil)

        let verbs = CounterphaseVerbs.specs(.mail(first.item!), knowledge: shell.knowledgeActions, taskApps: nil)
        #expect(verbs.map(\.title).contains("Share…"))
        #expect(ActionCommand.share.key == "⇧S" && ActionCommand.share.group == .counterphase)
        #expect(!KnowledgeSubject(key: "event:e", kind: .event, title: "T", date: Date()).canShare)
    }

    @Test func favouritePeopleSettings() throws {
        let store = FavouritePeopleStore(try CounterphaseSchema.open())
        let m = FavouritePeopleModel(store: store)
        m.beginAdd()
        m.editing?.name = "Alex Example"
        m.editing?.address = "Alex@Example.test"
        m.aliasText = "Al, Lex"
        #expect(m.save() && m.people.map(\.address) == ["alex@example.test"] && m.people[0].aliases == ["Al", "Lex"])
        m.beginEdit(m.people[0])
        m.editing?.address = "not an address"
        #expect(!m.save() && m.error != nil)
        m.cancel()
        m.remove(m.people[0])
        #expect(m.people.isEmpty)
    }

    @Test func theSheetRendersOffscreen() async throws {
        let m = ShareModel(subject: ShareModelTests.article, services: FakeShareServices())
        await m.start()
        await m.addFavourite(FavouritePerson(id: 1, name: "Sam Reader", address: "sam@example.test"))
        for expanded in [false, true] {
            m.expanded = expanded
            let view = ShareSheet(model: m, close: {}).counterphaseTheme().environment(\.apStaticRendering, true)
                .frame(width: expanded ? 680 : 540, height: 560)
            let r = ImageRenderer(content: view)
            r.scale = 2
            let image = try #require(r.cgImage)
            // PNGs for review with COUNTERPHASE_SHARE_SNAPSHOTS=<folder>.
            if let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SHARE_SNAPSHOTS"] {
                let rep = NSBitmapImageRep(cgImage: image)
                try rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("share-\(expanded ? "composer" : "sheet").png"))
            }
        }
    }
}
