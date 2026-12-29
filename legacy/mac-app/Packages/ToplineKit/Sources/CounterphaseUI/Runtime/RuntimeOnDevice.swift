// The on-device assistant's shared state, wired to the runtime: when the built-in model arrives or is removed, or
// Apple Intelligence becomes ready, the assistant is rebuilt; "Turn on Apple Intelligence" opens System Settings.

import AppKit
import CounterphaseModels

extension CounterphaseRuntime {
    /// `OnDeviceSetup.shared`, connected to this runtime (onboarding and Settings → Models share it).
    public var onDevice: OnDeviceSetup {
        let setup = OnDeviceSetup.shared
        setup.changed = { [weak self] in self?.modelsChanged() }
        OnDeviceSetup.openSettings = { NSWorkspace.shared.open($0) }
        return setup
    }
}
