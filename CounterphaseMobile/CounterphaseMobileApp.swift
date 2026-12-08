// The Counterphase iPhone app. A thin shell: the screens and state live in Packages/CounterphaseMobileKit
// (CounterphaseMobileUI, CounterphaseMobileCore, CounterphaseMobileServices) and the contracts in Packages/ToplineKit
// (CounterphaseSync). Until slice 1 brings the owner's iCloud container and the Mac's key, the app opens on the
// waiting Brief: the Today strip and Add work from the phone's own Calendar, and the demo (invented sample data) runs
// only when chosen there. No iCloud, no network and no entitlements yet.
//
// Launch arguments for screenshots and UI checks (explicit choices, never a silent fallback):
//   -companion.demo YES      start in the demo
//   -companion.tab mail      open on a tab (brief, mail, agents, reading, ask)
//   -companion.welcomed YES  skip the first-run screen (UserDefaults' argument domain)

import SwiftUI
import CounterphaseMobileUI
import CounterphaseMobileServices

@main
struct CounterphaseMobileApp: App {
    @State private var model: CompanionModel

    init() {
        let defaults = UserDefaults.standard
        let m = CompanionModel.launch(hasKey: false, demoChosen: defaults.bool(forKey: "companion.demo"),
                                      calendarService: EventKitCalendarService())
        if let tab = defaults.string(forKey: "companion.tab").flatMap(CompanionModel.Tab.init(rawValue:)) { m.tab = tab }
        _model = State(initialValue: m)
    }

    var body: some Scene {
        WindowGroup {
            CompanionRootView(model: model)
        }
    }
}
