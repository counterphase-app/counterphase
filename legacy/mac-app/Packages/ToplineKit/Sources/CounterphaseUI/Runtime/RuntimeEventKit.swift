// Calendar changes made outside Counterphase (a new event, a moved meeting) refresh the Brief's bounded window (today
// and tomorrow) without waiting for the two-minute cycle. Reminders already follow their own changes
// (RemindersViewModel.start). Both read the one shared EKEventStore (`SharedEventStore`).

import Foundation
import CounterphaseMail

extension CounterphaseRuntime {
    func watchCalendar() {
        guard calendarWatch == nil else { return }
        let events = deps.events
        calendarWatch = Task { [weak self] in
            let stream = await events.changes()
            for await _ in stream {
                guard let self, !Task.isCancelled else { return }
                await self.calendarChanged()
            }
        }
    }

    func calendarChanged() async {
        guard await deps.events.permission() == .granted else { return }
        shell.brief.update(await briefInputs(fetchCalendar: true))
        await shell.upcoming.calendarChanged()
    }
}
