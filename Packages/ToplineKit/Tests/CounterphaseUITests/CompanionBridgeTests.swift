// The Mac's side of the iPhone companion (phase 0, docs/ios-companion.md): the Brief becomes a snapshot that carries no
// body or address, an unchanged compose writes nothing, and the phone's intents run once through Mail's own actions.
// Synthetic data only (MailFixtures, BriefFixtures); memory transport only.

import Testing
import Foundation
import SwiftUI
import CounterphaseCore
import CounterphaseSync
import CounterphaseDesign
@testable import CounterphaseUI

@MainActor @Suite struct CompanionBridgeTests {
    func mailModel(_ actions: PreviewMailActions) -> MailViewModel {
        MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
    }

    func device() -> DeviceInfo { DeviceInfo(id: "mac-test", name: "Test Mac", platform: .mac, appVersion: "0.1.0", lastSeen: MailFixtures.now) }

    func snapshot(_ brief: BriefModel, mail: MailViewModel, at: Date = MailFixtures.now) -> BriefSnapshot {
        CompanionSnapshots.brief(brief.content, greeting: brief.greetingTitle(at: at), mail: mail.storeItems, device: "mac-test", at: at)
    }

    @Test func theBriefHookIsOffUnlessSomethingListens() {
        let brief = BriefFixtures.model()
        #expect(brief.onComposed == nil)
        #expect(CompanionSettings.isEnabled(UserDefaults(suiteName: "counterphase.tests.companion.\(UUID().uuidString)")!) == false)
    }

    @Test func theSettingStaysOffWithoutTheDeveloperFlag() {
        let name = "counterphase.tests.companion.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        defer { d.removePersistentDomain(forName: name) }
        d.set(true, forKey: CompanionSettings.enabledKey)
        #expect(CompanionSettings.isEnabled(d) == false)
        d.set(true, forKey: CompanionSettings.debugFlagKey)
        #expect(CompanionSettings.isEnabled(d))
        let id = CompanionSettings.deviceID(d)
        #expect(CompanionSettings.deviceID(d) == id)
    }

    @Test func theSnapshotCarriesWhatTheBriefShowsAndNoMore() throws {
        let brief = BriefFixtures.model()
        let mail = mailModel(PreviewMailActions())
        let s = snapshot(brief, mail: mail)
        #expect(s.mail.count == brief.content.mail.count)
        #expect(s.mail.map(\.subject) == brief.content.mail.map(\.subject))
        #expect(s.events.count == brief.content.events.count)
        #expect(s.held == brief.content.heldMail)
        #expect(!s.triage.isEmpty && s.triage.count <= CompanionSnapshots.triageCap)
        #expect(Array(s.triage.prefix(s.mail.count)) == s.mail)       // the Brief's own cards first
        // Never a body, a snippet or an address.
        let json = String(decoding: try JSONEncoder().encode(s), as: UTF8.self)
        for item in MailFixtures.items {
            if !item.addr.isEmpty { #expect(!json.contains(item.addr)) }
            if !item.snippet.isEmpty { #expect(!json.contains(item.snippet)) }
            if let body = MailFixtures.body(item), body.count > 40 { #expect(!json.contains(String(body.prefix(40)))) }
            if !item.mid.isEmpty { #expect(!json.contains(item.mid)) }
        }
    }

    @Test func anUnchangedComposePublishesNothing() async throws {
        let transport = MemorySyncTransport()
        let ring = SyncKeyring.generate()
        let mail = mailModel(PreviewMailActions())
        let brief = BriefFixtures.model()
        let bridge = CompanionBridge(transport: transport, ring: ring, device: device(), handler: CompanionIntentHandler.mail(mail),
                                     now: { MailFixtures.now })
        bridge.composed(snapshot(brief, mail: mail))
        await bridge.settle()
        #expect(bridge.publishCount == 1)
        // The same Brief a minute later: nothing to send.
        bridge.composed(snapshot(brief, mail: mail, at: MailFixtures.now.addingTimeInterval(60)))
        await bridge.settle()
        #expect(bridge.publishCount == 1)
        let held = try #require(try await transport.read(BriefSnapshot.self, id: "current", ring: ring))
        #expect(held.greeting == brief.greetingTitle(at: MailFixtures.now))
    }

    @Test func thePhonesArchiveRunsOnceThroughMail() async throws {
        let transport = MemorySyncTransport()
        let ring = SyncKeyring.generate()
        let actions = PreviewMailActions()
        let mail = mailModel(actions)
        let target = try #require(mail.storeItems.first { $0.inbox && !$0.filedByLabel })
        let bridge = CompanionBridge(transport: transport, ring: ring, device: device(), handler: CompanionIntentHandler.mail(mail),
                                     now: { MailFixtures.now })
        let intent = ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.mail, CompanionSnapshots.cardID(target)),
                                  verb: .archive)
        try await transport.publish(intent, ring: ring)
        await bridge.drain()
        try await transport.publish(intent, ring: ring)        // delivered twice
        await bridge.drain()
        await mail.pending?.value
        let calls = await actions.calls
        #expect(calls.filter { $0.0 == .archive && $0.1 == target.id }.count == 1)
        #expect(bridge.acks.map(\.outcome) == [.applied, .duplicate])
    }

    @Test func laterAndUnknownCardsAndAnswers() async throws {
        let actions = PreviewMailActions()
        let mail = mailModel(actions)
        let handler = CompanionIntentHandler.mail(mail)
        let target = try #require(mail.storeItems.first { $0.inbox })
        let until = MailFixtures.now.addingTimeInterval(3600 * 6)
        let later = ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.mail, CompanionSnapshots.cardID(target)),
                                 verb: .later(until: until))
        #expect(await handler.apply(later) == .done(.applied, "Later"))
        #expect(await actions.calls.contains { $0.0 == .later(until: Timestamp(until.timeIntervalSince1970)) && $0.1 == target.id })

        // Gone from the inbox once the store is loaded: "already done", which the phone keeps quiet about.
        let gone = ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.mail, "no-such-card"), verb: .archive)
        #expect(await handler.apply(gone) == .done(.alreadyDone, "That mail is no longer in your inbox"))
        let answer = ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.question, "q1"), verb: .answer(text: "Yes"))
        guard case .done(.unsupported, _) = await handler.apply(answer) else { Issue.record("expected unsupported"); return }
        let reply = ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.mail, CompanionSnapshots.cardID(target)),
                                 verb: .reply(text: "Hi"))
        guard case .done(.unsupported, _) = await handler.apply(reply) else { Issue.record("replies wait for amendment 3"); return }
    }

    @Test func showAndHoldBackGoThroughTeaching() async throws {
        let taught = TaughtBox()
        let item = MailFixtures.items[0]
        let handler = CompanionIntentHandler(resolve: { _ in item }, perform: { _, _ in .failure(MailActionError("unused")) },
                                             teach: { v, _ in taught.verbs.append(v) })
        let show = ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.mail, "x"), verb: .show)
        let hold = ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.mail, "x"), verb: .holdBack)
        #expect(await handler.apply(show) == .done(.applied, "Shown from now on"))
        #expect(await handler.apply(hold) == .done(.applied, "Held back from now on"))
        #expect(taught.verbs == [.show, .holdBack])
    }

    @Test func theMacPaletteComesFromTheSharedTokens() {
        #expect(APPalette.light == APPalette(tokens: .light))
        #expect(APPalette.mocha == APPalette(tokens: .mocha))
        #expect(PaletteTokens.light.today == 0x10998A)
        #expect(PaletteTokens.black.background == 0x050506)
        #expect(APRadius.card == 16)
    }
}

@MainActor final class TaughtBox { var verbs: [MailVerb] = [] }

/// Amendment 2 (docs/proposals/2026-12-06-iphone-architecture.md §10): the Mac acknowledges the phone only after the
/// mailbox's real outcome, and an inbox still loading defers instead of refusing.
@MainActor @Suite struct CompanionOutcomeTests {
    func device() -> DeviceInfo { DeviceInfo(id: "mac-test", name: "Test Mac", platform: .mac, appVersion: "0.1.0", lastSeen: MailFixtures.now) }

    func archive(_ item: MailItem) -> ActionIntent {
        ActionIntent(created: MailFixtures.now, device: "phone", target: .init(.mail, CompanionSnapshots.cardID(item)), verb: .archive)
    }

    @Test func aColdLaunchDefersUntilTheInboxHasLoaded() async throws {
        let transport = MemorySyncTransport()
        let ring = SyncKeyring.generate()
        let actions = PreviewMailActions()
        // As the runtime makes it at launch: no mail yet, the store not read.
        let mail = MailViewModel(items: [], actions: actions, clock: MailFixtures.clock, storeLoaded: false)
        let journal = MemoryJournalStore()
        let bridge = CompanionBridge(transport: transport, ring: ring, device: device(), handler: CompanionIntentHandler.mail(mail),
                                     journal: journal, now: { MailFixtures.now })
        let target = try #require(MailFixtures.items.first { $0.inbox && !$0.filedByLabel })
        let intent = archive(target)
        try await transport.publish(intent, ring: ring)
        // Several drains while the store is slow to load: nothing is refused, nothing is recorded, nothing is acked.
        await bridge.drain()
        await bridge.drain()
        #expect(bridge.acks.isEmpty)
        #expect(try await transport.list(.actionAck).isEmpty)
        #expect(try await transport.list(.actionIntent).count == 1)
        #expect(try await journal.load()[intent.id] == nil)
        #expect(await actions.calls.isEmpty)

        // The store loads; the deferred intent runs once.
        mail.update(items: MailFixtures.items)
        await bridge.drain()
        #expect(bridge.acks.map(\.outcome) == [.applied])
        #expect(await actions.calls.filter { $0.0 == .archive && $0.1 == target.id }.count == 1)
        #expect(try await transport.list(.actionIntent).isEmpty)
    }

    @Test func aStoreReadWithNoChangeStillCountsAsLoaded() {
        let mail = MailViewModel(items: [], actions: PreviewMailActions(), clock: MailFixtures.clock, storeLoaded: false)
        #expect(!mail.storeLoaded)
        mail.markStoreLoaded()          // an empty inbox: update(items:) never runs, the store was still read
        #expect(mail.storeLoaded)
    }

    @Test func aProviderRefusalIsAcknowledgedAsRefusedAndTheMailIsBack() async throws {
        let transport = MemorySyncTransport()
        let ring = SyncKeyring.generate()
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock)
        let bridge = CompanionBridge(transport: transport, ring: ring, device: device(), handler: CompanionIntentHandler.mail(mail),
                                     now: { MailFixtures.now })
        let target = try #require(mail.storeItems.first { $0.inbox && !$0.filedByLabel })
        await actions.failNextAction(MailActionError("The server refused the move"))
        try await transport.publish(archive(target), ring: ring)
        await bridge.drain()
        // The optimistic change would have said "Archived"; the ack carries the writer's real answer.
        #expect(bridge.acks.map(\.outcome) == [.rejected])
        #expect(bridge.acks.first?.message == "The server refused the move")
        let ack = try #require(try await transport.read(ActionAck.self, id: archive(target).id.uuidString, ring: ring) ?? bridge.acks.first)
        #expect(ack.outcome == .rejected)
        // Rolled back: the mail is in the list again, as the store has it.
        #expect(mail.items.contains { $0.id == target.id })
        #expect(!mail.overlay.has(.action(.archive), on: target.id))
    }

    @Test func performConfirmedReturnsTheWritersAnswer() async throws {
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock)
        let target = try #require(mail.storeItems.first { $0.inbox && !$0.filedByLabel })
        guard case .success = await mail.performConfirmed(.archive, on: target) else { Issue.record("expected success"); return }
        await actions.failNextAction(MailActionError("Offline"))
        let other = try #require(mail.storeItems.first { $0.inbox && !$0.filedByLabel && $0.id != target.id })
        #expect(await mail.performConfirmed(.archive, on: other) == .failure(MailActionError("Offline")))
    }
}

@MainActor @Suite struct CompanionConnectionSettingTests {
    @Test func theConnectionIsICloudUntilChosen() {
        let name = "counterphase.tests.companion.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        defer { d.removePersistentDomain(forName: name) }
        #expect(CompanionSettings.connection(d) == .iCloud)
        CompanionSettings.setConnection(.both, d)
        #expect(CompanionSettings.connection(d) == .both)
        d.set("carrier-pigeon", forKey: CompanionSettings.connectionKey)
        #expect(CompanionSettings.connection(d) == .iCloud)
    }

    @Test func theStatusLineNamesThePathHonestly() async {
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let device = DeviceInfo(id: "mac-test", name: "Test Mac", platform: .mac, appVersion: "0.1.0", lastSeen: MailFixtures.now)
        let lan = LoopbackDirectTransport(route: .tailscale)
        let composite = CompositeSyncTransport(mode: .both, direct: lan, cloud: MemorySyncTransport(),
                                               cloudName: CompanionSettings.previewCloudName)
        let bridge = CompanionBridge(transport: composite, ring: SyncKeyring.generate(), device: device,
                                     handler: CompanionIntentHandler.mail(mail), now: { MailFixtures.now })
        bridge.status = CompanionStatus()
        await bridge.refreshStatus()
        #expect(bridge.status.line == "Connected directly via Tailscale")
        await lan.setRoute(nil)
        await bridge.refreshStatus()
        #expect(bridge.status.line == "Using a folder on this Mac (preview; iCloud is not set up yet)")
    }
}
