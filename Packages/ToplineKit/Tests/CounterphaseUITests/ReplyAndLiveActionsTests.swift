import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

/// The reply box in the reader, and the live actions' local paths (Later, teaching, undo, errors as fixed text).
/// Server writes are covered against the fake IMAP server in CounterphaseMailTests.
@MainActor @Suite struct ReplyAndLiveActionsTests {
    let actions = PreviewMailActions()

    func model() -> MailViewModel {
        MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
    }

    @Test func replyOpensTheBoxAndSavesToDrafts() async throws {
        let m = model()
        m.select("i:1")
        m.handle(.char("r"))
        await m.pending?.value
        let c = try #require(m.compose)
        #expect(m.isReading && c.itemID == 1 && c.phase == .writing && !c.canSave)

        m.saveReply()                        // empty: nothing happens
        #expect(await actions.drafts.isEmpty)
        m.compose?.text = "Thanks, see you then."
        m.saveReply()
        await m.pending?.value
        let drafts = await actions.drafts
        #expect(drafts.count == 1 && drafts[0].0 == "Thanks, see you then." && drafts[0].1 == 1)
        #expect(m.compose?.isSaved == true)
        #expect(m.status == "Preview only: nothing was saved")
        m.saveReply()                        // a saved reply is not saved twice
        await m.pending?.value
        #expect(await actions.drafts.count == 1)
    }

    @Test func typingInTheBoxNeverTriggersMailKeys() async {
        let m = model()
        m.activate("i:1")
        m.startReply(m.openItem!)
        m.editorFocused = true
        for key in ["e", "p", "m", "z", "l", "j"] { #expect(m.handle(.char(Character(key))) == false) }
        await m.pending?.value
        #expect(await actions.calls.isEmpty)
        #expect(await actions.undos == 0)
        #expect(m.handle(.escape))           // Esc closes the box, not the reader
        #expect(m.compose == nil && m.isReading && !m.editorFocused)
    }

    @Test func theBoxBelongsToOneMail() {
        let m = model()
        m.activate("i:1")
        m.startReply(m.openItem!)
        m.handle(.char("j"))                 // reading the next mail drops the unsent box
        #expect(m.openItem?.id != 1 && m.compose == nil)
        m.startReply(m.openItem!)
        m.closeReader()
        #expect(m.compose == nil)
    }

    @Test func failuresShowFixedText() async throws {
        struct Failing: MailActions {
            func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome { throw MailActionError("Archive failed") }
            func undo() async throws -> MailActionOutcome { throw MailActionError("x") }
            func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome {
                throw MailActionError("The mailbox does not exist on the server, and nothing here creates one")
            }
        }
        let m = MailViewModel(items: MailFixtures.items, actions: Failing(), clock: MailFixtures.clock)
        m.select("i:1")
        m.handle(.char("e"))
        await m.pending?.value
        #expect(m.status == "Archive failed · the mail is back in the inbox")
        #expect(m.items.contains { $0.id == 1 }, "rolled back")
        m.startReply(m.current!)
        m.compose?.text = "Hello"
        m.saveReply()
        await m.pending?.value
        #expect(m.compose?.phase == .failed("The mailbox does not exist on the server, and nothing here creates one"))
    }

    // MARK: Live actions, local paths

    nonisolated static let now = Date(timeIntervalSince1970: 1_796_083_200)

    func live() throws -> (LiveMailActions, CounterphaseStore, MailItem) {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        let header = MessageHeader(mid: "m1@example.test", account: "icloud", ts: 1_796_000_000, fromName: "Sender",
                                   fromAddr: "sender@example.test", subject: "Synthetic")
        try store.record([FetchedMessage(header: header, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: 1),
                                         role: .inbox, flags: [])], now: 1_796_000_000)
        let id = try #require(try store.message(mid: "m1@example.test")).id
        let writer = MailboxWriter(store: store, clock: { Self.now })
        let item = MailItem(id: id, mid: "m1@example.test", account: "icloud", from: "Sender", addr: "sender@example.test",
                            subject: "Synthetic", ts: 1_796_000_000)
        return (LiveMailActions(writer: writer, store: store, clock: { Self.now }), store, item)
    }

    @Test func liveLaterAndTeachingStayLocalAndLaterUndoes() async throws {
        let (a, store, item) = try live()
        let until = Int(Self.now.timeIntervalSince1970) + 3600
        let out = try await a.perform(.later(until: until), on: item)
        #expect(out == MailActionOutcome(message: "Hidden until later", undoable: true))
        #expect(try store.snoozed(kind: "mail", now: Int(Self.now.timeIntervalSince1970)) == [String(item.id): until])
        #expect(try await a.undo().message == "Back from later")
        #expect(try store.snoozed(kind: "mail", now: Int(Self.now.timeIntervalSince1970)).isEmpty)
        #expect(try await a.undo().message == "Nothing to undo")

        #expect(try await a.perform(.teachMatters, on: item).undoable == false)
        _ = try await a.perform(.teachNotMatters, on: item)
        #expect(try store.feedback().map(\.kind) == ["teach_imp", "teach_not"])
        #expect(try store.writeLog().isEmpty)   // nothing touched a mailbox
    }

    @Test func liveErrorsAreFixedText() async throws {
        let (a, store, item) = try live()
        var other = item
        other.id = 999
        await #expect(throws: MailActionError("This message is not in the inbox any more")) { try await a.perform(.archive, on: other) }
        await #expect(throws: MailActionError("Pick a time in the future")) { try await a.perform(.later(until: 1), on: item) }
        try MailAccounts.save([], to: store)
        await #expect(throws: MailActionError("This account is not set up")) { try await a.perform(.pin, on: item) }
        await #expect(throws: MailActionError("This account is not set up")) { try await a.saveDraft("Hello", replyingTo: item) }
    }
}
