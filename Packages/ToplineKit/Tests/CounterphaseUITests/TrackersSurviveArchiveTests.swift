// Trackers survive archiving: archiving an order email keeps its delivery tracker and body,
// deleting removes it (both live in the runtime and on reload), and clicking an archived tracker
// card opens the archived message in the Mail reader. Synthetic fixtures only.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseMail
@testable import CounterphaseUI

private struct TrackerQuietSync: MailSyncing {
    func syncAll() async -> [AccountSyncReport] { [] }
}

private struct TrackerNoServer: Error {}

private struct TrackerFixedCreds: MailCredentials {
    func password(for account: MailAccount) throws -> String? { "synthetic-app-password" }
}

private struct TrackerNoKeychain: AccountSaving {
    func save(_ account: MailAccount, password: String, in store: CounterphaseStore) throws {
        try MailAccounts.save([account], to: store)
    }
}

private enum TrackerClock {
    static let now = MailFixtures.now
    static var nowStamp: Timestamp { Timestamp(now.timeIntervalSince1970) }
    static var calendar: Calendar { MailFixtures.clock.calendar }
}

@MainActor @Suite struct TrackersSurviveArchiveTests {
    private static func seedOrder(in store: CounterphaseStore, uid: Int64, mid: String, subject: String,
                                  folder: String = "INBOX", role: FolderRole = .inbox, daysAgo: Int = 2,
                                  category: String = "delivery",
                                  bodyText: String = "Your parcel is on its way with Royal Mail. Order #ORD-12345. Track: https://track.example.test/p/12345") throws -> Int64 {
        let nowStamp = TrackerClock.nowStamp
        let ts = nowStamp - daysAgo * 86_400
        let header = MessageHeader(mid: mid, account: "icloud", ts: ts, fromName: "Acme Parcel Co",
                                   fromAddr: "dispatch@example.test", toAddrs: "reader@example.test",
                                   subject: subject, snippet: bodyText)
        try store.record([FetchedMessage(header: header,
                                         location: LocationKey(account: "icloud", folder: folder, uidvalidity: 7, uid: uid),
                                         role: role, flags: [])], now: nowStamp)
        let id = try #require(try store.message(mid: mid)?.id)
        try store.saveBody(StoredBody(msgID: id,
                                      raw: Data("From: Acme Parcel Co <dispatch@example.test>\r\nSubject: \(subject)\r\n\r\n\(bodyText)".utf8),
                                      text: bodyText, kind: "plain", rich: false, attachments: [], fetched: nowStamp))
        try store.db.write { db in
            try db.execute(sql: """
                INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
                VALUES (?, ?, 0.5, 'quiet', '{}', 0, '', ?)
                """, arguments: [id, category, nowStamp])
        }
        return id
    }

    @Test func archivedMailKeepsTrackerWhileDeletedMailDropsIt() async throws {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([MailAccount.iCloud(username: "reader@example.test", id: "icloud")], to: store)
        let msgID = try Self.seedOrder(in: store, uid: 1, mid: "order-1@example.test",
                                       subject: "Your Acme order #ORD-12345 has shipped")
        let writer = MailboxWriter(store: store, credentials: TrackerFixedCreds(), clock: { TrackerClock.now },
                                   timeZone: TrackerClock.calendar.timeZone) { _ in throw TrackerNoServer() }
        let deps = RuntimeDependencies(
            store: store, sync: TrackerQuietSync(),
            mailActions: LiveMailActions(writer: writer, store: store, clock: { TrackerClock.now }),
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes(),
                                       timeZone: TrackerClock.calendar.timeZone, clock: { TrackerClock.now }),
            events: EventsSource(store: InMemoryEventStore([], permission: .notDetermined),
                                 timeZone: TrackerClock.calendar.timeZone, clock: { TrackerClock.now }),
            classifiers: { _ in ClassifierSet(primary: RulesClassifier(), shadow: nil, name: "rules") },
            summaries: { _ in nil },
            now: { TrackerClock.now }, calendar: TrackerClock.calendar, interval: .seconds(3600))
        let runtime = CounterphaseRuntime(deps, accountSaver: TrackerNoKeychain())
        await runtime.reload()

        let item = try #require(runtime.shell.mail.storeItems.first { $0.id == msgID })
        #expect(runtime.shell.brief.content.trackers.contains { $0.msgId == msgID })

        // Archiving removes the mail from the inbox list, but keeps its parcel tracker alive.
        try store.relocate(msgID: msgID,
                           from: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: 1),
                           to: LocationKey(account: "icloud", folder: "Archive", uidvalidity: 9, uid: 101),
                           role: .archive, now: TrackerClock.nowStamp)
        await runtime.settled(.archive, on: item)
        #expect(!runtime.shell.mail.storeItems.contains { $0.id == msgID })
        #expect(runtime.shell.brief.content.trackers.contains { $0.msgId == msgID })

        // Reloading from the store still preserves the archived parcel tracker.
        await runtime.reload()
        #expect(runtime.shell.brief.content.trackers.contains { $0.msgId == msgID })

        // Deleting removes the tracker immediately and excludes it on reload.
        try store.relocate(msgID: msgID,
                           from: LocationKey(account: "icloud", folder: "Archive", uidvalidity: 9, uid: 101),
                           to: LocationKey(account: "icloud", folder: "Deleted Messages", uidvalidity: 10, uid: 201),
                           role: .trash, now: TrackerClock.nowStamp)
        await runtime.settled(.delete, on: item)
        #expect(!runtime.shell.brief.content.trackers.contains { $0.msgId == msgID })
        await runtime.reload()
        #expect(!runtime.shell.brief.content.trackers.contains { $0.msgId == msgID })
    }

    @Test func trackerMailExcludesDeletedAndGoneMessages() throws {
        let store = try CounterphaseStore.inMemory()
        let inboxID = try Self.seedOrder(in: store, uid: 1, mid: "inbox-order@example.test",
                                         subject: "Order #1001 shipped", folder: "INBOX", role: .inbox)
        let archivedID = try Self.seedOrder(in: store, uid: 2, mid: "archived-order@example.test",
                                            subject: "Order #1002 shipped", folder: "Archive", role: .archive)
        let trashedID = try Self.seedOrder(in: store, uid: 3, mid: "trashed-order@example.test",
                                           subject: "Order #1003 shipped", folder: "Deleted Messages", role: .trash)
        let goneID = try Self.seedOrder(in: store, uid: 4, mid: "gone-order@example.test",
                                        subject: "Order #1004 shipped", folder: "INBOX", role: .inbox)
        try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [4], now: TrackerClock.nowStamp)

        let mail = try RuntimeStore(store).trackerMail(now: TrackerClock.nowStamp)
        let ids = Set(mail.map(\.id))
        #expect(ids.contains(inboxID))
        #expect(ids.contains(archivedID))
        #expect(!ids.contains(trashedID))
        #expect(!ids.contains(goneID))
    }

    @Test func archivedTrackerCardOpensItsMessage() async throws {
        let store = try CounterphaseStore.inMemory()
        let msgID = try Self.seedOrder(in: store, uid: 2, mid: "archived-card@example.test",
                                       subject: "Your Acme parcel #ORD-9988 has shipped",
                                       folder: "Archive", role: .archive)
        let data = RuntimeStore(store)
        let shell = ShellModel(tab: .brief, mail: MailViewModel(items: [], actions: PreviewMailActions()))
        shell.mail.searchIndex = StoreMailSearchIndex(store: store)
        shell.mail.body = { item in try? data.bodyHTML(item.id) }
        #expect(!shell.mail.items.contains { $0.id == msgID })
        #expect(!shell.mail.storeItems.contains { $0.id == msgID })

        let tracker = Tracker(key: "acme:ORD-9988", merchant: "Acme Parcel Co", carrier: "Royal Mail",
                              status: "Shipped", rank: 3, kind: "parcel", order: "ORD-9988", eta: "",
                              msgId: msgID, ts: TrackerClock.nowStamp - 2 * 86_400)
        shell.openTracker(tracker)
        await shell.openMailTask?.value

        #expect(shell.tab == .mail)
        #expect(shell.mail.openItem?.id == msgID)
        #expect(shell.mail.openItem?.inbox == false)
        #expect(shell.mail.openItem?.subject == "Your Acme parcel #ORD-9988 has shipped")
    }
}
