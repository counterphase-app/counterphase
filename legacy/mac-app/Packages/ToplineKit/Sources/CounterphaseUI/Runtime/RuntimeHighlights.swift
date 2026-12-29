// Organised highlights on the runtime (3 December 2026): focus reading learns what an item is from the store (a
// feed's name and kind, a Reading list row), and the Highlights list reads every highlight from it. Kept apart from
// the shared runtime files so it merges cleanly.

import Foundation
import CounterphaseCore
import CounterphaseStore

extension CounterphaseRuntime {
    func configureHighlights() {
        let store = deps.store
        // A mail in the inbox describes itself (its category says newsletter or mail); a feed item, a Reading list row
        // or a mail no longer listed is read from its tables.
        shell.focus.describe = { [weak self] item, key in
            if !item.mid.hasPrefix("feed:"), self?.shell.mail.items.contains(where: { $0.id == item.id }) == true { return nil }
            guard let record = (try? store.highlightItemFromSources(key: key)) ?? nil else { return nil }
            return HighlightExport.Source(record: record)
        }
        let library = shell.readingList.highlights
        library.load = { HighlightsSnapshot.read(store) }
        library.keptText = { key in (try? store.highlightItemText(key: key)) ?? nil }
        library.now = deps.now
    }
}
