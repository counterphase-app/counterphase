// Done on a Brief event: it leaves the Brief (the calendar keeps it), survives a relaunch, and Z brings it back.
// Synthetic events only.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct BriefEventDoneTests {
    let now = MailFixtures.now
    var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }

    func model(_ events: [BriefEvent]) -> BriefModel {
        let m = BriefFixtures.model(inputs: BriefInputs(calendar: .events(events)), settings: BriefSettings(chips: [BriefChipSpec(.clock)]))
        m.caps = ["events": 5, "reminders": 3]
        return m
    }

    @Test func doneTakesAnEventOffTheBriefAndUndoBringsItBack() {
        let pickup = BriefEvent(id: "pickup", title: "Pick up", start: stamp - 600, end: stamp + 1800)
        let other = BriefEvent(id: "drinks", title: "Drinks", start: stamp + 3600, end: stamp + 7200)
        let m = model([pickup, other])
        var saved: [String: Timestamp] = [:]
        m.saveDoneEvents = { saved = $0 }
        #expect(m.cards.contains { $0.event?.title == "Pick up" })
        m.markDone(m.cards.compactMap(\.event).first { $0.title == "Pick up" }!)
        #expect(!m.cards.contains { $0.event?.title == "Pick up" })
        #expect(m.cards.contains { $0.event?.title == "Drinks" })
        #expect(saved.count == 1)
        m.undo()
        #expect(m.cards.contains { $0.event?.title == "Pick up" })
        #expect(saved.isEmpty)
    }

    @Test func lessAndNeverStillApplyWithCompletedRemindersAndEvents() throws {
        let done = BriefEvent(id: "done", title: "Done event", start: stamp - 600, end: stamp + 1800)
        let less = BriefEvent(id: "less", title: "Less event", start: stamp + 3600, end: stamp + 7200)
        let finish = ReminderItem(id: "finish", title: "Finish reminder", due: stamp, matters: true, rank: 1, tier: .new)
        let never = ReminderItem(id: "never", title: "Never reminder", due: stamp, matters: true, rank: 1, tier: .new)
        let m = model([done, less])
        m.update(BriefInputs(reminders: [finish, never], calendar: .events([done, less])))
        func rule(_ id: String, key: String, effect: RuleEffect) -> KnowledgeRecord {
            var body = RuleBody(condition: .always, effect: .held)
            body.destination = .brief
            body.targets = [RuleTarget(.item, key: key, label: id)]
            body.verb = effect
            return KnowledgeRecord(id: id, kind: .rule, says: id, created: stamp, rule: body)
        }
        m.setRules([rule("less", key: "event:less", effect: .less), rule("never", key: "reminder:never", effect: .never)])
        #expect(m.content.events.map(\.title) == [done.title])
        #expect(m.content.reminders.map(\.id) == [finish.id])
        m.complete(finish)
        #expect(m.content.reminders.isEmpty)
        m.markDone(try #require(m.content.events.first))
        #expect(m.content.events.isEmpty)
        #expect(m.content.reminders.isEmpty)
    }

    @Test func savedDoneEventsStayOffAfterRelaunchAndOldOnesAreDropped() {
        let pickup = BriefEvent(id: "pickup", title: "Pick up", start: stamp - 600, end: stamp + 1800)
        let m = model([pickup])
        m.loadDoneEvents(["pickup:\(pickup.start)": pickup.end, "old:1": stamp - 3 * 86_400])
        #expect(!m.cards.contains { $0.event?.title == "Pick up" })
        #expect(m.doneEvents.count == 1, "a done event two days past its end is forgotten")
    }
}
