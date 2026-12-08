// F1: From picker visibility, per-reply selection, undo preservation, and Settings -> Accounts "Reply from" default.
// Synthetic data only (example.test).

import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI
import ToplineSecrets

private struct ReplyFromNoopSync: MailSyncing {
    func syncAll() async -> [AccountSyncReport] { [] }
    func syncAll(landed: MailLanded?) async -> [AccountSyncReport] { [] }
    func syncInbox(accounts: Set<String>?, landed: MailLanded?) async -> [AccountSyncReport] { [] }
    func waitUntilIdle() async {}
}

@Suite @MainActor struct ReplyFromPickerTests {
    private func seedIncoming(store: CounterphaseStore, account: MailAccount, mid: String, to: String) throws -> MailItem {
        let msg = FetchedMessage(
            header: MessageHeader(mid: mid, account: account.id, ts: 1_000, fromName: "Sam",
                                  fromAddr: "sam@example.test", toAddrs: to, subject: "Plans", snippet: "Thursday?"),
            location: LocationKey(account: account.id, folder: "INBOX", uidvalidity: 1, uid: 1),
            role: .inbox, flags: []
        )
        try store.record([msg], now: 1)
        let id = try #require(try store.message(mid: mid, account: account.id)).id
        return MailItem(id: id, mid: mid, account: account.id, from: "Sam", addr: "sam@example.test",
                        subject: "Plans", ts: 1_000, inbox: true, snippet: "Thursday?")
    }

    @Test func pickerHiddenWithOneSendCapableOptionAndShownWithMoreThanOne() throws {
        let store = try CounterphaseStore.inMemory()
        let personal = MailAccount.iCloud(username: "personal@example.test", id: "personal")
        try MailAccounts.save([personal], to: store)
        let item = try seedIncoming(store: store, account: personal, mid: "m1@example.test", to: "personal@example.test")

        let data = RuntimeStore(store)
        let actions = PreviewMailActions(canSend: true)
        let vm = MailViewModel(items: [item], actions: actions)
        vm.replyContext = { it in try? data.replyContext(it.id, timeZone: TimeZone(secondsFromGMT: 0)!) }

        // Only 1 send-capable account/address -> hidden.
        vm.startReply(item)
        let c1 = try #require(vm.compose)
        #expect(c1.fromOptions.count == 1)
        #expect(!c1.showsFromPicker)
        #expect(c1.fromAccountID == "personal")
        #expect(c1.fromAddress == "personal@example.test")
        vm.discardReply()

        // Add a second send-capable account -> shown.
        let work = MailAccount.gmail(username: "work@example.test", id: "work")
        try MailAccounts.save([personal, work], to: store)
        vm.startReply(item)
        let c2 = try #require(vm.compose)
        #expect(c2.fromOptions.count == 2)
        #expect(c2.showsFromPicker)
        #expect(c2.fromAccountID == "personal")
        #expect(c2.displayFromAddress == "personal@example.test")
    }

    @Test func perReplyChangeAppliesOnlyToThatReplyAndSurvivesUndo() async throws {
        let store = try CounterphaseStore.inMemory()
        let personal = MailAccount.iCloud(username: "personal@example.test", id: "personal")
        let work = MailAccount.gmail(username: "work@example.test", id: "work")
        try MailAccounts.save([personal, work], to: store)
        let item1 = try seedIncoming(store: store, account: personal, mid: "m1@example.test", to: "personal@example.test")
        let item2 = try seedIncoming(store: store, account: personal, mid: "m2@example.test", to: "personal@example.test")

        let data = RuntimeStore(store)
        let actions = PreviewMailActions(canSend: true)
        let vm = MailViewModel(items: [item1, item2], actions: actions)
        vm.replyContext = { it in try? data.replyContext(it.id, timeZone: TimeZone(secondsFromGMT: 0)!) }
        vm.undoSendSeconds = 5
        vm.undoPause = { _ in try await Task.sleep(for: .seconds(10)) }

        // Change From on item1 to work.
        vm.startReply(item1)
        let workOption = try #require(vm.compose?.fromOptions.first { $0.accountID == "work" })
        vm.setReplyFrom(workOption)
        vm.updateText("Sounds good.")
        #expect(vm.compose?.request().fromAccountID == "work")
        #expect(vm.compose?.request().fromAddress == "work@example.test")

        // Send and immediately Undo -> From selection stays on work.
        vm.send()
        #expect(vm.pendingSend?.phase == .waiting)
        vm.undoSend()
        #expect(vm.compose?.fromAccountID == "work")
        #expect(vm.compose?.fromAddress == "work@example.test")

        // Now actually send (with 0s pause) and verify PreviewMailActions received the override.
        vm.undoSendSeconds = 0
        vm.send()
        await vm.pending?.value
        let sends = await actions.sends
        #expect(sends.count == 1)
        #expect(sends[0].0.fromAccountID == "work")
        #expect(sends[0].0.fromAddress == "work@example.test")

        // Starting a reply on item2 still defaults to personal (per-reply only).
        vm.discardReply()
        vm.startReply(item2)
        #expect(vm.compose?.fromAccountID == "personal")
        #expect(vm.compose?.fromAddress == "personal@example.test")
    }

    @Test func settingsDefaultReplyAccountPersistsAndIsClearedWhenTargetRemoved() throws {
        let h = try SettingsHarness()
        let personal = MailAccount.iCloud(username: "personal@example.test", id: "personal")
        let work = MailAccount.gmail(username: "work@example.test", id: "work")
        try MailAccounts.save([personal, work], to: h.store)
        let item = try seedIncoming(store: h.store, account: personal, mid: "m1@example.test", to: "personal@example.test")

        h.model.reload()
        #expect(h.model.sendableAccounts.count == 2)

        h.model.setDefaultReplyAccount("work", for: "personal")
        #expect(h.calls.contains("prefs"))
        #expect(h.model.accounts.first(where: { $0.id == "personal" })?.defaultReplyAccountID == "work")

        let ctx = try #require(try RuntimeStore(h.store).replyContext(item.id, timeZone: TimeZone(secondsFromGMT: 0)!))
        #expect(ctx.defaultFrom?.accountID == "work")
        #expect(ctx.defaultFrom?.address == "work@example.test")

        // Removing the target account via CounterphaseRuntime clears any dangling defaultReplyAccountID.
        let cal = Calendar(identifier: .gregorian)
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        let deps = RuntimeDependencies(
            store: h.store,
            sync: ReplyFromNoopSync(),
            mailActions: PreviewMailActions(canSend: true),
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes(), timeZone: cal.timeZone, clock: { now }),
            events: EventsSource(store: InMemoryEventStore([], permission: .notDetermined), timeZone: cal.timeZone, clock: { now }),
            classifiers: { _ in ClassifierSet(primary: RulesClassifier(), shadow: nil, name: "rules") },
            summaries: { _ in nil }
        )
        let runtime = CounterphaseRuntime(deps)
        try runtime.removeAccount("work", credentials: nil, deleter: nil)
        let loaded = try MailAccounts.load(from: h.store)
        #expect(loaded.count == 1)
        #expect(loaded[0].defaultReplyAccountID == nil)
    }
}
