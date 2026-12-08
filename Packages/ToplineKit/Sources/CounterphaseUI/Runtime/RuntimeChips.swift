// The Brief's top bar in the runtime: what the bar's commands do (save the list to Settings → Brief, record an OK for a
// host, keep a key in the Keychain, Refresh now, reveal counterphase.toml, retire the "+" hint) and the board's readings
// reaching the Brief.

import Foundation
import CounterphaseCore
import CounterphaseConfig
import CounterphaseMail
import ToplineSecrets

extension CounterphaseRuntime {
    func configureChips() {
        chipBoard.onChange = { [weak self] in
            guard let self else { return }
            self.shell.brief.settings.readings = self.chipBoard.readings
        }
        let keychain = KeychainStore(service: KeychainMailCredentials.service)
        shell.brief.chipActions = BriefChipActions(
            save: { [weak self] chips, consent in self?.saveChips(chips, consent: consent) },
            allow: { [weak self] hosts in self?.allowChipHosts(hosts) },
            refreshNow: { [weak self] id in self?.chipBoard.refreshNow(id) },
            saveKey: { account, key in try? keychain.set(key, for: account) },
            hasKey: { account in ((try? keychain.get(account)) ?? nil).map { !$0.isEmpty } ?? false },
            revealConfig: { [weak self] in self?.config.reveal() },
            nudgeDone: { [weak self] in
                guard let self else { return }
                self.chipNudge.markDone()
                self.applyBriefSettings()
            },
            movedDone: { [weak self] in
                guard let self else { return }
                self.sideMove.markDone()
                self.applyBriefSettings()
            },
            dayRowOff: { [weak self] kind in
                guard let self else { return }
                var prefs = self.store.preference(BriefPreferences.key, default: BriefPreferences())
                prefs.setDayRow(kind, on: false)
                try? self.store.setSetting(BriefPreferences.key, json: prefs)
                self.loadPreferences()
            })
        applyBriefSettings()
    }

    /// The bar's list as edited on the Brief: saved to Settings → Brief, as if changed there.
    func saveChips(_ chips: [BriefChipSpec], consent: [String]) {
        var prefs = store.preference(BriefPreferences.key, default: BriefPreferences())
        prefs.chips = Array(chips.prefix(BriefPreferences.maxChips))
        if let w = chips.first(where: { $0.kind == .weather })?.place { prefs.lastWeatherPlace = w }
        for h in consent where prefs.chipConsents[h] == nil { prefs.chipConsents[h] = deps.now() }
        try? store.setSetting(BriefPreferences.key, json: prefs)
        loadPreferences()
    }

    /// Your OK for hosts, without changing the list (a chip set in counterphase.toml).
    func allowChipHosts(_ hosts: [String]) {
        saveChips(store.preference(BriefPreferences.key, default: BriefPreferences()).chips, consent: hosts)
    }
}

/// Keys for keyed chip sources (AeroDataBox, a CoinGecko Demo key), from the app's Keychain service.
public struct KeychainChipKeys: ChipKeyReading {
    let keychain = KeychainStore(service: KeychainMailCredentials.service)
    public init() {}
    public func key(_ account: String) -> String? { (try? keychain.get(account)) ?? nil }
}
