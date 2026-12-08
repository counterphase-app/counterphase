// Personal agents that email, and what becomes of their mail (5 December 2026): an archived answer stays in the
// conversation and can still be answered; a deleted one leaves at once, without waiting for a rebuild. Synthetic
// fixtures only; nothing is sent or printed.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
@testable import CounterphaseUI

private let stamp = Timestamp(MailFixtures.now.timeIntervalSince1970)

@MainActor @Suite struct AgentMailLifecycleTests {
    /// Records one message and returns its id.
    func put(_ store: CounterphaseStore, mid: String, from: String = "bot@example.com", to: String = "reader@example.test",
             subject: String, folder: String, role: FolderRole, uid: Int64, minutesAgo: Int, inReplyTo: String = "") throws -> Int64 {
        let ts = stamp - minutesAgo * 60
        let header = MessageHeader(mid: mid, account: "icloud", ts: ts, fromName: from == "bot@example.com" ? "Test Bot" : "Reader",
                                   fromAddr: from, toAddrs: to, subject: subject, inReplyTo: inReplyTo,
                                   snippet: "A synthetic line.", replyLine: "A synthetic line.")
        try store.record([FetchedMessage(header: header, location: LocationKey(account: "icloud", folder: folder, uidvalidity: 7, uid: uid),
                                         role: role, flags: ["\\Seen"])], now: ts)
        return try #require(try store.message(mid: mid)?.id)
    }

    func move(_ store: CounterphaseStore, _ id: Int64, from: (String, Int64), to: (String, Int64), role: FolderRole) throws {
        try store.relocate(msgID: id, from: LocationKey(account: "icloud", folder: from.0, uidvalidity: 7, uid: from.1),
                           to: LocationKey(account: "icloud", folder: to.0, uidvalidity: 7, uid: to.1), role: role, now: stamp)
    }

    @Test func turnsWithNoLiveCopyOrOnlyOneInTrashLeaveTheConversation() throws {
        let store = try CounterphaseStore.inMemory()
        let kept = try put(store, mid: "kept@example.com", subject: "Kept answer", folder: "Archive", role: .archive, uid: 1, minutesAgo: 50)
        let binned = try put(store, mid: "binned@example.com", subject: "Binned answer", folder: "Deleted Messages", role: .trash,
                             uid: 2, minutesAgo: 40)
        let gone = try put(store, mid: "gone@example.com", subject: "Gone answer", folder: "INBOX", role: .inbox, uid: 3, minutesAgo: 30)
        try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [3], now: stamp)
        let asked = try put(store, mid: "asked@example.com", from: "reader@example.test", to: "bot@example.com",
                            subject: "A question still waiting", folder: "Sent", role: .sent, uid: 4, minutesAgo: 20)
        let askedGone = try put(store, mid: "asked-gone@example.com", from: "reader@example.test", to: "bot@example.com",
                                subject: "A question deleted from Sent", folder: "Sent", role: .sent, uid: 5, minutesAgo: 10)
        try store.markGone(account: "icloud", folder: "Sent", uidvalidity: 7, uids: [5], now: stamp)

        let ids = try store.assistantTurns(senders: ["bot@example.com"], limit: 50).map(\.message.id)
        #expect(ids == [asked, kept])
        #expect(!ids.contains(binned) && !ids.contains(gone) && !ids.contains(askedGone))
    }

    @Test func aSingleArchiveOrDeleteReachesTheAgentAndReplyOpensArchivedMail() async throws {
        let store = try CounterphaseStore.inMemory()
        let waiting = try put(store, mid: "waiting@example.com", subject: "Shall I book it?", folder: "INBOX", role: .inbox,
                              uid: 1, minutesAgo: 20)
        let older = try put(store, mid: "older@example.com", subject: "Here is the summary", folder: "Archive", role: .archive,
                            uid: 2, minutesAgo: 90)
        let runtime = try lifecycleRuntime(store)
        await runtime.showLanded()          // sorts the fixture mail (the pipeline), then loads it
        let assistants = try #require(runtime.shell.agents.personal?.assistants)
        #expect(assistants.add(kind: .other, name: "Test Bot", senders: ["bot@example.com"]) == nil)
        await runtime.reload()
        await runtime.waitUntilIdle()
        let bot = try #require(assistants.assistants.first)
        #expect(Set(assistants.history(of: bot).map(\.id)) == [waiting, older])
        let item = try #require(assistants.mail.first { $0.id == waiting })

        // Archived here: no rebuild runs, yet the agent's mail follows. It is history now, no longer inbox mail.
        try move(store, waiting, from: ("INBOX", 1), to: ("Archive", 101), role: .archive)
        await runtime.settled(.archive, on: item)
        #expect(!assistants.mail.contains { $0.id == waiting })
        #expect(assistants.history(of: bot).first { $0.id == waiting }?.item.inbox == false)

        // Reply on an archived answer: the mail opens from the store, then the reply box, and its buttons find it.
        runtime.shell.mail.closeReader()
        assistants.reply?(older)
        await runtime.shell.openMailTask?.value
        #expect(runtime.shell.mail.openItem?.id == older && runtime.shell.mail.compose?.itemID == older)
        #expect(runtime.shell.mail.composeItem(older) != nil)
        runtime.shell.mail.closeReader()

        // Deleted: it leaves the conversation now.
        try move(store, older, from: ("Archive", 2), to: ("Deleted Messages", 201), role: .trash)
        await runtime.settled(.delete, on: MailSearch.item(try #require(try store.storedHit(id: older))))
        #expect(assistants.history(of: bot).map(\.id) == [waiting])
        await runtime.waitUntilIdle()
    }
}
