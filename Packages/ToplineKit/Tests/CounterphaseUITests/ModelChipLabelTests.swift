// The sidebar's model chip shows one short name on one line (beta test, 5 December 2026); both models are in the hover.

import Testing
import CounterphaseModels
@testable import CounterphaseUI

@Suite struct ModelChipLabelTests {
    @Test func theChipShowsTheAssistantsPlainName() {
        let chip = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: true,
                                  summaries: ModelRouteSetting(route: .builtIn))
        #expect(chip.shortLabel == "Built-in model")
        #expect(chip.label == "GLiNER · Built-in model", "the hover and VoiceOver keep both")
        let none = ModelChip.make(classifier: ClassifierSetting(primary: .rules), glinerInstalled: false, summaries: nil)
        #expect(none.shortLabel == "No assistant model")
    }

    @Test func anOnDeviceModelPutOffIsNamedNotCalledBroken() {
        let later = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: false,
                                   summaries: ModelRouteSetting(route: .builtIn), summariesError: true)
        #expect(later.shortLabel == "Built-in model", "Download later is a choice; Needs a hand explains it")
    }
}
