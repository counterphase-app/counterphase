// The phone's pure state: launch mode (amendment 6), the local overlay (plan §4.2, amendment 2) and the calendar fake.
// Invented data only.

import Testing
import Foundation
import CounterphaseSync
@testable import CounterphaseMobileCore
@testable import CounterphaseMobileServices

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

@Suite struct CompanionModeTests {
    @Test func theKeyWinsAndTheDemoIsOnlyEverChosen() {
        #expect(CompanionMode.decide(hasKey: false, demoChosen: false) == .waitingForKey)
        #expect(CompanionMode.decide(hasKey: false, demoChosen: true) == .demo)
        #expect(CompanionMode.decide(hasKey: true, demoChosen: false) == .live)
        #expect(CompanionMode.decide(hasKey: true, demoChosen: true) == .live)
    }

    @Test func onlyLiveSendsAndTheDemoSaysSo() {
        #expect(CompanionMode.live.sends)
        #expect(!CompanionMode.demo.sends)
        #expect(!CompanionMode.waitingForKey.sends)
        #expect(CompanionMode.demo.line.contains("Demo"))
        #expect(CompanionMode.waitingForKey.line.hasPrefix("Waiting for the key from your Mac"))
    }
}

@Suite struct LocalOverlayTests {
    func ack(_ id: UUID, _ outcome: ActionAck.Outcome, _ message: String = "", at: Date = t0.addingTimeInterval(5)) -> ActionAck {
        ActionAck(intent: id, outcome: outcome, message: message, at: at)
    }

    @Test func anActedCardStaysAwayUntilTheMacAnswers() {
        var o = LocalOverlay()
        let id = UUID()
        o.acted(on: "m1", intent: id, at: t0)
        #expect(o.hides("m1"))
        #expect(!o.hides("m2"))
        #expect(o.receive(ack(id, .applied)) == .keep)
        #expect(o.hides("m1"))
    }

    @Test func aRefusedCardComesBackWithTheMacsLine() {
        var o = LocalOverlay()
        let id = UUID()
        o.acted(on: "m1", intent: id, at: t0)
        #expect(o.receive(ack(id, .rejected, "Mail could not move that message")) == .restore(card: "m1", line: "Mail could not move that message"))
        #expect(!o.hides("m1"))
    }

    @Test(arguments: [ActionAck.Outcome.unsupported, .expired, .withdrawn, .unknown])
    func everyOtherRefusalAlsoRestores(_ outcome: ActionAck.Outcome) {
        var o = LocalOverlay()
        let id = UUID()
        o.acted(on: "m1", intent: id, at: t0)
        #expect(o.receive(ack(id, outcome, "No")) == .restore(card: "m1", line: "No"))
    }

    @Test func alreadyDoneIsSilentAndTheCardStaysAway() {
        var o = LocalOverlay()
        let id = UUID()
        o.acted(on: "m1", intent: id, at: t0)
        #expect(o.receive(ack(id, .alreadyDone, "That mail is no longer in your inbox")) == .silent)
        #expect(o.hides("m1"))
    }

    @Test func anUncertainAnswerAsksTheOwnerToCheck() {
        var o = LocalOverlay()
        let id = UUID()
        o.acted(on: "m1", intent: id, at: t0)
        #expect(o.receive(ack(id, .uncertain, "Check on your Mac")) == .check(line: "Check on your Mac"))
        #expect(o.hides("m1"))
    }

    @Test func anAckForSomeoneElseIsIgnored() {
        var o = LocalOverlay()
        #expect(o.receive(ack(UUID(), .applied)) == .unknown)
    }

    @Test func anOlderSnapshotCannotBringACardBack() {
        var o = LocalOverlay()
        let id = UUID()
        o.acted(on: "m1", intent: id, at: t0)
        _ = o.receive(ack(id, .applied, at: t0.addingTimeInterval(5)))
        // Composed before the Mac applied the choice: still lists the card, which must stay away.
        o.snapshot(cards: ["m1", "m2"], composed: t0.addingTimeInterval(1))
        #expect(o.hides("m1"))
        // A newer snapshot without the card finishes the entry.
        o.snapshot(cards: ["m2"], composed: t0.addingTimeInterval(10))
        #expect(!o.hides("m1"))
        #expect(o.entries.isEmpty)
    }

    @Test func anUnansweredEntrySurvivesSnapshots() {
        var o = LocalOverlay()
        o.acted(on: "m1", intent: UUID(), at: t0)
        o.snapshot(cards: [], composed: t0.addingTimeInterval(100))
        #expect(o.hides("m1"))
    }

    @Test func twentySecondsWithoutAnAnswerSaysWaiting() {
        var o = LocalOverlay()
        let id = UUID()
        o.acted(on: "m1", intent: id, at: t0)
        #expect(o.waiting(now: t0.addingTimeInterval(19)).isEmpty)
        #expect(o.waiting(now: t0.addingTimeInterval(20)) == ["m1"])
        _ = o.receive(ack(id, .applied))
        #expect(o.waiting(now: t0.addingTimeInterval(60)).isEmpty)
    }

    @Test func theOverlayKeepsAcrossARelaunch() throws {
        var o = LocalOverlay()
        o.acted(on: "m1", intent: UUID(), at: t0)
        let back = try JSONDecoder().decode(LocalOverlay.self, from: JSONEncoder().encode(o))
        #expect(back == o)
    }
}

@Suite struct FakeCalendarServiceTests {
    @Test func itFiltersByTimeAndRespectsAccess() async throws {
        let morning = EventCard(id: "e1", title: "Stand-up", start: t0, end: t0.addingTimeInterval(900))
        let evening = EventCard(id: "e2", title: "Dinner", start: t0.addingTimeInterval(36_000), end: t0.addingTimeInterval(39_600))
        let due = ReminderCard(id: "r1", title: "Post the parcel", list: "Errands", due: t0.addingTimeInterval(3_600))
        let undated = ReminderCard(id: "r2", title: "Someday", list: "Errands")
        let open = FakeCalendarService(events: [morning, evening], reminders: [due, undated])
        #expect(try await open.events(from: t0, to: t0.addingTimeInterval(3_600)).map(\.id) == ["e1"])
        #expect(try await open.reminders(dueBefore: t0.addingTimeInterval(7_200)).map(\.id) == ["r1", "r2"])

        let closed = FakeCalendarService(granted: (false, true), events: [morning], reminders: [due])
        #expect(await closed.access() == CalendarAccessState(events: .denied, reminders: .granted))
        #expect(try await closed.events(from: t0, to: t0.addingTimeInterval(3_600)).isEmpty)
        #expect(try await closed.reminders(dueBefore: t0.addingTimeInterval(7_200)).count == 1)
    }
}
