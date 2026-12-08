// What the pages' bars need from the shell (8 December 2026; Ask/OmnibarView.swift, Ask/OmnibarPages.swift).

import Foundation
import CounterphaseCore

extension ShellModel {
    func wireOmnibars() {
        // Agenda's bar finds among the events and reminders Ask already knows.
        upcoming.omniItems = { [weak self] in
            guard let self else { return [] }
            return self.briefAgendaAskItems(now: self.upcoming.now(), calendar: self.upcoming.calendar)
        }
        // Feeds' requests ("add a reminder…", "write to…") read the clock the Brief does.
        let brief = self.brief
        social.assistant.now = { [weak brief] in brief?.now() ?? Date() }
        social.assistant.calendar = brief.calendar
        itemAskRouter.now = { [weak brief] in brief?.now() ?? Date() }
        itemAskRouter.calendar = brief.calendar
    }
}
