// The bonsai in the runtime: its two small records in the store's `setting` table (which plant, whether one is
// planted; the tree's dates and growth), and the way to Settings → Appearance. The weather it follows is the Brief's
// own reading, handed to the side panel's section: nothing is fetched for it.

import Foundation

extension CounterphaseRuntime {
    /// Reads the bonsai's records into the shell. Called with the other preferences: at launch, when Settings saves,
    /// and after a wipe.
    func loadBonsai() {
        let bonsai = shell.bonsai
        bonsai.now = deps.now
        bonsai.saveGarden = { [weak self] garden in try? self?.store.setSetting(BonsaiGarden.key, json: garden) }
        bonsai.savePreferences = { [weak self] prefs in try? self?.store.setSetting(BonsaiPreferences.key, json: prefs) }
        bonsai.openSettings = { [weak self] in self?.shell.openSettings?(.appearance) }
        bonsai.load(preferences: store.preference(BonsaiPreferences.key, default: BonsaiPreferences()),
                    garden: store.preference(BonsaiGarden.key, default: BonsaiGarden()))
    }
}
