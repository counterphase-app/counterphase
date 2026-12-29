// Screenshot and brain-dump to Agenda on the runtime (Upcoming/AgendaReviewModel.swift): images and typed dumps are
// read on the "Summaries and drafts" route (deps.summaries), the same as Quick add. With AI off (no model chosen)
// nothing is sent (a dump is then read on this Mac); an on-device model is refused images before anything leaves the
// Mac, and reads a dump with its compact schema. Events go to the Counterphase-only calendar or EventKit, reminders
// to Reminders, and only in the live app; tests never write to Calendar.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

struct LiveAgendaImageReader: AgendaImageReading {
    /// Nil: AI is off. Throws: the chosen route cannot be built (consent, key).
    let model: @Sendable () throws -> ConfiguredModel?
    let database: any DatabaseWriter
    let now: @Sendable () -> Date

    func read(_ image: Data, now: Date, timeZone: TimeZone) async -> AgendaImageResult {
        let m: ConfiguredModel?
        do { m = try model() } catch { return .failed("The assistant model is not available. Check Settings → AI & Usage.") }
        let extractor = AgendaImageExtractor(model: m, database: database, now: self.now)
        return await Task.detached { await extractor.extract(image, now: now, timeZone: timeZone) }.value
    }
}

struct LiveAgendaTextReader: AgendaTextReading {
    /// Nil: AI is off. Throws: the chosen route cannot be built (consent, key).
    let model: @Sendable () throws -> ConfiguredModel?
    let database: any DatabaseWriter
    let now: @Sendable () -> Date

    func read(_ text: String, now: Date, timeZone: TimeZone, context: AgendaTextContext) async -> AgendaTextResult {
        let m: ConfiguredModel?
        do { m = try model() } catch { return .aiOff }
        let extractor = AgendaTextExtractor(model: m, database: database, now: self.now)
        // Detached: closing the sheet drops the answer (AgendaReviewModel's generation), not a call half-way through.
        return await Task.detached { await extractor.extract(text, now: now, timeZone: timeZone, context: context) }.value
    }
}

extension CounterphaseRuntime {
    func configureScreenshotAgenda() {
        let store = store, deps = deps
        let local = LocalCalendarStore(store: store)
        let review = AgendaReviewModel(
            reader: LiveAgendaImageReader(model: { try deps.summaries(store) }, database: store.db, now: deps.now),
            textReader: LiveAgendaTextReader(model: { try deps.summaries(store) }, database: store.db, now: deps.now),
            writer: deps.liveMail != nil ? EventKitQuickAddWriter() : nil,     // tests never write to Calendar or Reminders
            local: local, quickAddSettings: StoreQuickAddSettings(store: store),
            timeZone: deps.calendar.timeZone, now: { deps.now() })
        review.isOnCalendar = { [weak self] title, start in
            (self?.shell.upcoming.hasEvent(title: title, start: start) ?? false) || ((try? local.hasDuplicate(title: title, start: start)) ?? false)
        }
        review.onAdded = { [weak self] in
            guard let self else { return }
            await self.shell.upcoming.calendarChanged()
            self.shell.brief.refresh()
        }
        shell.upcoming.agendaReview = review
    }
}
