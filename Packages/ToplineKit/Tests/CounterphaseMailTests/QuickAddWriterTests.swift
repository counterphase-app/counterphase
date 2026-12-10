// QuickAddWriter: verifies EventKit alarm mapping for EventAlertSetting (.calendarDefault, .none, .minutes(N))
// without touching Calendar or Reminders on this Mac.

import CounterphaseCore
import CounterphaseMail
import EventKit
import Foundation
import Testing

@Suite struct QuickAddWriterTests {
    @Test func applyAlertMapsCalendarDefaultNoneAndMinuteOffsets() throws {
        let store = EKEventStore()
        let start = Date(timeIntervalSince1970: 1_796_724_000)

        let defaultEvent = EKEvent(eventStore: store)
        defaultEvent.startDate = start
        defaultEvent.endDate = start.addingTimeInterval(3600)
        let before = defaultEvent.alarms
        EventKitQuickAddWriter.applyAlert(.calendarDefault, to: defaultEvent)
        #expect(defaultEvent.alarms == before, ".calendarDefault leaves alarms untouched for Apple Calendar")

        let silentEvent = EKEvent(eventStore: store)
        silentEvent.startDate = start
        silentEvent.endDate = start.addingTimeInterval(3600)
        silentEvent.alarms = [EKAlarm(relativeOffset: -600)]
        EventKitQuickAddWriter.applyAlert(.none, to: silentEvent)
        #expect((silentEvent.alarms ?? []).isEmpty, ".none clears alarms explicitly")

        for minutes in [0, 5, 10, 15, 30, 60, 120, 1440] {
            let e = EKEvent(eventStore: store)
            e.startDate = start
            e.endDate = start.addingTimeInterval(3600)
            EventKitQuickAddWriter.applyAlert(.minutes(minutes), to: e)
            let alarm = try #require(e.alarms?.first)
            #expect(e.alarms?.count == 1)
            #expect(alarm.relativeOffset == TimeInterval(-minutes * 60))
        }

        let clamped = EKEvent(eventStore: store)
        EventKitQuickAddWriter.applyAlert(.minutes(-10), to: clamped)
        #expect(clamped.alarms?.first?.relativeOffset == 0)
    }

    @Test func newEventDefaultsToCalendarDefaultAlert() {
        let start = Date(timeIntervalSince1970: 1_796_724_000)
        let e = NewEvent(title: "Stand-up", start: start, end: start.addingTimeInterval(1800), allDay: false)
        #expect(e.alert == .calendarDefault)
        let explicit = NewEvent(title: "Dentist", start: start, end: start.addingTimeInterval(3600), allDay: false, alert: .minutes(30))
        #expect(explicit.alert == .minutes(30))
    }
}
