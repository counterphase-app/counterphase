// CounterphaseRunner.xpc: the headless CLI runner (docs/proposals/2026-12-09-agents-pane-redesign-fable.md §3.3-3.5).
// Embedded in Counterphase.app/Contents/XPCServices; launchd starts it on the app's first connection. It is not
// sandboxed, has the hardened runtime and no entitlements in Release, and joins the user's session (Info.plist
// XPCService JoinExistingSession) so the CLIs find their own sign-in in the login keychain. All logic lives in
// CounterphaseRunnerKit; this file only wires the listener.

import CounterphaseRunnerKit
import Darwin
import Foundation

// A CLI that exits before reading its prompt must never take the runner down with it.
signal(SIGPIPE, SIG_IGN)

#if DEBUG
let configuration = RunnerConfiguration.debug
#else
let configuration = RunnerConfiguration.release
#endif

guard configuration.requirementCompiles,
      let account = UserAccount.current(),
      let store = try? RunnerStore.prepare(at: RunnerStore.defaultDirectory(account: account, debug: configuration.isDebug)),
      let core = try? RunnerCore(.init(account: account, store: store, prompter: SystemGrantPrompter(),
                                       searchPath: { LoginShellPath.read(account: account) }))
else {
    exit(EXIT_FAILURE)
}

// Only Counterphase itself (team J5JYPLBT6Z, dev.mpuricelli.counterphase; Developer ID in Release) may connect.
// Applied per-connection inside RunnerListenerDelegate (NSXPCListener.service() has no underlying xpc_connection_t).
let delegate = RunnerListenerDelegate(core: core, codeSigningRequirement: configuration.codeSigningRequirement)
let listener = NSXPCListener.service()
listener.delegate = delegate
listener.resume()
