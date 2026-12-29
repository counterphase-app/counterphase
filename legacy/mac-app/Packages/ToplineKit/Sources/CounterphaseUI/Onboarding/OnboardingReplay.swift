// "Replay onboarding", for the developer: the whole flow again over the data that is already there, so it can be
// tried without losing a setup. It is offered in Debug builds, and in any build after
//     defaults write dev.mpuricelli.counterphase CounterphaseReplayOnboarding -bool YES
// Nothing is saved until the last step is finished; closing the replay saves nothing.

import SwiftUI
import Observation

/// Whether a replay was asked for. The Help menu sets it; the main window shows the flow as a sheet.
@MainActor @Observable
public final class OnboardingReplay {
    public static let shared = OnboardingReplay()

    /// The defaults flag that offers the menu item outside Debug builds.
    public static let defaultsKey = "CounterphaseReplayOnboarding"

    public var requested = false

    /// One-shot: opens the replay at the next launch, then clears itself (3 December 2026). The other flag only offers
    /// the Help menu item.
    ///     defaults write dev.mpuricelli.counterphase CounterphaseReplayOnboardingAtLaunch -bool YES
    public static let atLaunchKey = "CounterphaseReplayOnboardingAtLaunch"

    /// True once per set flag: the flag is cleared as it is read.
    public static func takeLaunchRequest(defaults: UserDefaults = .standard) -> Bool {
        guard defaults.bool(forKey: atLaunchKey) else { return false }
        defaults.removeObject(forKey: atLaunchKey)
        return true
    }

    public init() {}

    /// Debug builds always offer it; other builds only with the defaults flag.
    public static func isAvailable(defaults: UserDefaults = .standard) -> Bool {
        #if DEBUG
        return true
        #else
        return defaults.bool(forKey: defaultsKey)
        #endif
    }

    public static func isAvailable(debugBuild: Bool, flag: Bool) -> Bool { debugBuild || flag }
}

/// The replay as a sheet over the app: one flow per showing, built on the running app's services.
struct OnboardingReplaySheet: ViewModifier {
    var runtime: CounterphaseRuntime
    @Bindable var replay: OnboardingReplay
    @State private var flow: OnboardingFlow?

    func body(content: Content) -> some View {
        content
            .task { if OnboardingReplay.takeLaunchRequest() { replay.requested = true } }
            .sheet(isPresented: $replay.requested, onDismiss: { flow = nil }) {
                Group {
                    if let flow {
                        OnboardingView(flow: flow)
                    } else {
                        Color.clear.onAppear {
                            flow = OnboardingFlow(services: .replay(runtime: runtime) { replay.requested = false }, mode: .replay)
                        }
                    }
                }
                .frame(width: OnboardingView.defaultSize.width, height: OnboardingView.defaultSize.height)
                .counterphaseTheme()
                .environment(\.apDarkStyle, runtime.appearance.darkStyle)
                .environment(\.apConfig, runtime.config.values)
            }
    }
}

extension View {
    /// Shows the onboarding replay over this view when the Help menu asks for it.
    func onboardingReplay(runtime: CounterphaseRuntime) -> some View {
        modifier(OnboardingReplaySheet(runtime: runtime, replay: .shared))
    }
}

/// The Help menu's item, for the app's `commands`. Empty when replays are not offered or onboarding itself is showing.
public struct ReplayOnboardingCommand: View {
    var enabled: Bool

    public init(enabled: Bool) { self.enabled = enabled }

    public var body: some View {
        if OnboardingReplay.isAvailable() {
            Button("Replay Onboarding…") { OnboardingReplay.shared.requested = true }
                .disabled(!enabled)
        }
    }
}
