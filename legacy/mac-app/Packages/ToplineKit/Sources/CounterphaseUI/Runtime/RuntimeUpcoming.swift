// Upcoming reads Calendar through the same `EventsSource` as the Brief: five weeks at first, more as the focus moves
// forward (Upcoming/UpcomingModel.swift). Calendar changes made outside the app read the covered range again. The
// events read also give the trips for each day's weather (UpcomingExtrasService).

import Foundation
import CounterphaseMail
import CounterphaseCore

extension CounterphaseRuntime {
    func configureUpcoming() {
        let events = deps.events
        let now = deps.now
        shell.upcoming.now = { now() }
        shell.calendarDetails = deps.details
        // Edit and Delete in the Brief's and Agenda's detail popover (Components/ItemEditSession.swift).
        shell.upcoming.setEditor(deps.editor)
        shell.brief.setEditor(deps.editor)
        // Later on events (the Brief and Agenda) moves them through the same writer (Components/EventLaterModel.swift).
        shell.eventLater.editor = deps.editor
        shell.upcoming.loadEvents = { from, to in
            guard await events.requestAccess() == .granted else { throw EventsError.notGranted }
            return try await events.range(from: from, to: to)
        }
        // Counterphase's own events still show when Calendar access is off, beside the "Calendar access is off" line.
        shell.upcoming.loadLocalEvents = { from, to in await events.localRange(from: from, to: to) }
        // Weather and holidays on each day (Upcoming/UpcomingExtras.swift): the Brief's Open-Meteo OK and place.
        let extras = UpcomingExtrasService(extras: shell.upcoming.extras, store: deps.store, forecasts: forecastFetcher,
                                           holidays: holidayFetcher, calendar: shell.upcoming.calendar, now: { now() },
                                           preferences: { [weak self] in self?.upcomingPreferences ?? UpcomingPreferences() },
                                           brief: { [weak self] in (self?.briefPreferences ?? BriefPreferences(), self?.config.values.briefChips) })
        upcomingExtras = extras
        // The side panel's other weather places, and the Brief's chip on a travel day (4 December 2026).
        extras.places = { [weak self] in
            guard let self else { return [] }
            let chips = BriefChipResolution.chips(self.briefPreferences, file: self.config.values.briefChips)
            return BriefChipPlacement.items(.weather, in: chips).compactMap { $0.place?.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        }
        extras.onApply = { [weak self, weak extras] in
            guard let self, let extras = extras?.extras else { return }
            let brief = self.shell.brief
            if brief.settings.elsewhere != extras.elsewhere { brief.settings.elsewhere = extras.elsewhere }
            if brief.settings.days != extras.weather { brief.settings.days = extras.weather }
        }
        shell.upcoming.eventsRead = { [weak extras] events in extras?.eventsChanged(events) }
    }
}
