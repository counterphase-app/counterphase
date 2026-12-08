// Quick add in Upcoming on the runtime (Upcoming/QuickAddModel.swift): the request is read on the "Summaries and
// drafts" route (deps.summaries: the built-in model on this Mac by default, inside MLXGate, or the assistant model the
// user chose; a hosted one only with consent), and a failed model never moves to another one. The booking lookup reads
// mail in the store through the search index and is matched on this Mac: no mail text goes to any model. Writes go
// through EventKit (CounterphaseMail/EventKit/QuickAddWriter.swift) or a connected task app; only the live app writes.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

/// The summaries route, built when needed (a route changed in Settings applies at once).
struct LiveQuickAddInterpreter: QuickAddInterpreting {
    let model: @Sendable () -> ConfiguredModel?
    let database: any DatabaseWriter
    let now: @Sendable () -> Date

    func interpret(_ text: String, now: Date, calendar: Calendar) async -> QuickAddInterpretation {
        guard let m = model() else { return .unavailable }
        let engine = QuickAddEngine(model: m, database: database, now: self.now)
        return await Task.detached { await engine.interpret(text, now: now, calendar: calendar) }.value
    }
}

extension CounterphaseRuntime {
    func configureQuickAdd() {
        let store = store, deps = deps
        let quick = QuickAddModel(
            interpreter: LiveQuickAddInterpreter(model: { (try? deps.summaries(store)) ?? nil }, database: store.db, now: deps.now),
            context: StoreQuickAddContext(store: store, now: deps.now),
            writer: deps.liveMail != nil ? EventKitQuickAddWriter() : nil,     // tests never write to Calendar or Reminders
            settings: StoreQuickAddSettings(store: store), calendar: deps.calendar, now: { deps.now() })
        quick.taskApps = { [weak self] in self?.shell.tasks?.settings.connected ?? [] }
        quick.addTask = { [weak self] draft in
            guard let tasks = self?.shell.tasks else { throw QuickAddWriteError.notAccepted("Task apps are not set up.") }
            return try await tasks.addFromQuickAdd(draft)
        }
        shell.upcoming.quickAdd = quick
        // The Brief's "+" beside Today opens the same quick add; something added or undone there refreshes the Brief too.
        shell.brief.quickAdd = quick
        let upcomingChanged = quick.changed
        quick.changed = { [weak self] kind, day in
            await upcomingChanged(kind, day)
            self?.shell.brief.refresh()
        }
    }

    /// ⌘N (File → Add to Upcoming…): Upcoming, with the keyboard in the quick-add field.
    public func quickAdd() {
        shell.select(.reminders)
        shell.upcoming.quickAdd?.focus()
    }

    /// ⌘⇧N: the side panel opens on Quick note with the keyboard in its field (switched on if it was off).
    public func quickNote() {
        shell.openQuickNote()
    }
}
