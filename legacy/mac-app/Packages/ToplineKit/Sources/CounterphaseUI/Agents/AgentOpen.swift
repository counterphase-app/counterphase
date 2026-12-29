// Open on an agent's row brings the app that hosts it to the front (owner, 3 December 2026: "allow me to open the item
// in the app"): T3 Code for its threads and the sessions it runs; for a command-line session, the terminal that owns
// its process (its parents walked with sysctl, as far as the sandbox allows), else the first terminal that is open,
// else Terminal; Claude and Codex for their own apps. NSWorkspace only, no AppleScript. A T3 Code chat opens on that chat (t3code://threads/…, AgentsModel.open); this
// helper opens the app itself (a terminal session, Claude, Codex, or T3 Code when its environment id is unknown).

import AppKit
import CounterphaseAgentKit

@MainActor
public struct AgentAppOpener {
    /// The app for a bundle id, when installed.
    var appURL: (String) -> URL?
    /// Bundle ids of apps running now.
    var running: () -> [String]
    /// The app that owns a process (its parents walked); nil when it cannot be told.
    var owner: (Int32) -> String?
    var activate: (URL) -> Void

    public init(appURL: @escaping (String) -> URL?, running: @escaping () -> [String], owner: @escaping (Int32) -> String?,
                activate: @escaping (URL) -> Void) {
        self.appURL = appURL; self.running = running; self.owner = owner; self.activate = activate
    }

    public static func live() -> AgentAppOpener {
        AgentAppOpener(
            appURL: { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) },
            running: { NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier) },
            owner: { pid in
                ProcessAncestry.hostBundle(pid, skipping: [Bundle.main.bundleIdentifier ?? ""], bundleID: { path in
                    // A process's app: by its bundle when the sandbox lets us read it, else by what is running there.
                    Bundle(path: path)?.bundleIdentifier
                        ?? NSWorkspace.shared.runningApplications.first { $0.bundleURL?.path == path }?.bundleIdentifier
                })
            },
            activate: { url in
                let config = NSWorkspace.OpenConfiguration()
                config.activates = true
                NSWorkspace.shared.openApplication(at: url, configuration: config, completionHandler: nil)
            })
    }

    /// Nil when an app came to the front, else a plain line why not.
    public func open(_ host: AgentHost, pid: Int32?) -> String? {
        switch host {
        case .t3Code, .app:
            guard let id = host.bundleID, let url = appURL(id) else { return "\(host.name) isn't installed on this Mac." }
            activate(url)
            return nil
        case .terminal:
            let open = Set(running())
            var candidates: [String] = []
            if let pid, let id = owner(pid) { candidates.append(id) }
            candidates += AgentHost.terminals.filter(open.contains)
            candidates.append("com.apple.Terminal")
            for id in candidates {
                if let url = appURL(id) { activate(url); return nil }
            }
            return "No terminal app was found to open."
        }
    }
}
