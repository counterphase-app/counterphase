import Foundation
import Testing
@testable import CounterphaseUI

@MainActor struct OnboardingReplayLaunchTests {
    @Test func launchFlagOpensOnceThenClears() {
        let d = UserDefaults(suiteName: "replay-launch-\(UUID().uuidString)")!
        #expect(!OnboardingReplay.takeLaunchRequest(defaults: d))
        d.set(true, forKey: OnboardingReplay.atLaunchKey)
        #expect(OnboardingReplay.takeLaunchRequest(defaults: d))
        #expect(!OnboardingReplay.takeLaunchRequest(defaults: d), "a one-shot: the second launch is normal")
    }
}
