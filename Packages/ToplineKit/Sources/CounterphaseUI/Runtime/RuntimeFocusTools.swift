// The side panel's focus timer and sound on the runtime (Side/FocusTools.swift): their record in the store's `setting`
// table (under the Brief widgets' old key), the clock the timer reads, the Dock badge and bounce, which only the live
// app sets, and the greeting's encouraging lines, which share the record.

import Foundation
import AppKit

extension CounterphaseRuntime {
    /// Reads the focus tools' record into the shell: at launch, when Settings saves and after a wipe. The panel's own
    /// changes (the timer's ⋯) are laid over the stored record.
    func loadFocusTools() {
        let tools = shell.focusTools
        tools.stored = { [weak self] in
            self?.store.preference(FocusToolPreferences.key, default: FocusToolPreferences()) ?? FocusToolPreferences()
        }
        tools.save = { [weak self] prefs in try? self?.store.setSetting(FocusToolPreferences.key, json: prefs) }
        let pomodoro = tools.pomodoro
        let deps = deps
        pomodoro.now = { deps.now() }
        pomodoro.calendar = deps.calendar
        if deps.liveMail != nil {         // only the live app touches the Dock; tests never do
            pomodoro.badge = { text in NSApp?.dockTile.badgeLabel = text }
            pomodoro.attention = {     // a single Dock bounce, only when Counterphase is in the background
                guard let app = NSApp, !app.isActive else { return }
                app.requestUserAttention(.informationalRequest)
            }
        }
        let prefs = store.preference(FocusToolPreferences.key, default: FocusToolPreferences())
        tools.load(prefs)
        if shell.brief.encouraging != prefs.encouraging { shell.brief.encouraging = prefs.encouraging }
    }
}
