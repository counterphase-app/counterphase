// The working indicators' pace (overnight audit, 7 December 2026): capped frame rates, and no redraws while the app
// is in the background, so a long agent run does not keep the Mac awake for dots nobody sees.

import Testing
import SwiftUI
@testable import CounterphaseUI

@Suite struct WorkingIndicatorPaceTests {
    @Test func pausesOnlyWhenTheAppIsInactive() {
        #expect(WorkingIndicatorPace.paused(.inactive))
        #expect(!WorkingIndicatorPace.paused(.active))
        #expect(!WorkingIndicatorPace.paused(.key))
    }

    @Test func framesAreCappedBelowTheDisplayRate() {
        #expect(WorkingIndicatorPace.dotsInterval >= 1.0 / 20)
        #expect(WorkingIndicatorPace.barInterval >= 1.0 / 30)
    }

    @Test func theWaveStillCyclesAtTheCappedRate() {
        // At 20 frames a second a 1.2 s wave has 24 frames: the first dot reaches both its brightest and dimmest.
        let frames = (0..<24).map { WorkingDots.opacity(at: Double($0) * WorkingIndicatorPace.dotsInterval, index: 0) }
        #expect((frames.max() ?? 0) > 0.95 && (frames.min() ?? 1) < 0.3)
    }
}
