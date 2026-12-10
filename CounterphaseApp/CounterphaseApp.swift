// The Counterphase app. A thin shell: everything lives in Packages/ToplineKit (Counterphase* targets).

import AppKit
import SwiftUI
import CounterphaseUI

/// Ensures in-flight mailbox writes (such as a bulk Archive of notifications) finish reaching iCloud/Gmail before
/// macOS terminates Counterphase, instead of dropping the queue mid-batch.
@MainActor
final class CounterphaseAppDelegate: NSObject, NSApplicationDelegate {
    weak var runtime: CounterphaseRuntime?

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let runtime, runtime.hasPendingMailWrites else { return .terminateNow }
        Task { @MainActor in
            await runtime.flushPendingMailWrites(timeout: .seconds(25))
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}

@main
struct CounterphaseApp: App {
    @NSApplicationDelegateAdaptor(CounterphaseAppDelegate.self) private var appDelegate
    /// The runtime on the real store, mailboxes, EventKit and models, or why the store could not be opened.
    @State private var runtime: Result<CounterphaseRuntime, StartupError>
    /// Sparkle updates in Release builds with an update key; nil otherwise (SoftwareUpdater.swift).
    @State private var updates: SoftwareUpdates?

    init() {
        let runtime = Result { try CounterphaseRuntime.live() }.mapError { StartupError(reason: String(describing: $0)) }
        // Started early, as Sparkle asks, so the daily check is scheduled from launch.
        let (updates, offReason) = SparkleUpdater.make()
        if case .success(let r) = runtime {
            r.updates = updates
            r.updatesOffReason = offReason
        }
        _runtime = State(initialValue: runtime)
        _updates = State(initialValue: updates)
    }

    var body: some Scene {
        WindowGroup("Counterphase", id: "main") {
            Group {
            switch runtime {
            case .success(let r):
                CounterphaseLiveView(runtime: r)
                    .onAppear { appDelegate.runtime = r }
            case .failure(let e): CounterphaseStartupFailure(reason: e.reason)
            }
            }
        }
        // First launch (3 December 2026): a sensible window, not the content's ideal size. Fits a 13-inch Air with room
        // to spare, centred; a size the user picks is remembered by macOS from then on.
        .defaultSize(width: 1280, height: 820)
        .defaultWindowPlacement { _, context in
            let screen = context.defaultDisplay.visibleRect
            let size = CGSize(width: min(1280, screen.width * 0.9), height: min(820, screen.height * 0.88))
            return WindowPlacement(CGPoint(x: screen.midX - size.width / 2, y: screen.midY - size.height / 2), size: size)
        }
        // 3 December 2026: no toolbar at all; the shell draws its own two panel buttons in the title-bar strip. The
        // title stays for the Window menu, Mission Control and VoiceOver.
        .windowStyle(.hiddenTitleBar)
        .commands {
            // The standard About panel, with the early-beta line and the licence link (Components/BetaNotice.swift).
            CommandGroup(replacing: .appInfo) {
                Button("About Counterphase") { AboutPanel.show() }
                AcknowledgementsCommand()
                // Sparkle (Release builds only): greyed while a check is under way.
                if let updates { CheckForUpdatesButton(updates: updates) }
            }
            // Edit → Undo (⌘Z) / Redo (⇧⌘Z): native text undo while typing; app-wide undo across every tab otherwise.
            CommandGroup(replacing: .undoRedo) {
                if case .success(let r) = runtime, !r.needsOnboarding {
                    Button("Undo") { r.shell.performUndoCommand() }.keyboardShortcut("z", modifiers: [.command])
                    Button("Redo") { r.shell.performRedoCommand() }.keyboardShortcut("z", modifiers: [.command, .shift])
                } else {
                    Button("Undo") { NSApp.sendAction(Selector(("undo:")), to: nil, from: nil) }.keyboardShortcut("z", modifiers: [.command])
                    Button("Redo") { NSApp.sendAction(Selector(("redo:")), to: nil, from: nil) }.keyboardShortcut("z", modifiers: [.command, .shift])
                }
            }
            // Quick add in Upcoming (⌘N) takes the place of New Window.
            CommandGroup(replacing: .newItem) {
                if case .success(let r) = runtime, !r.needsOnboarding {
                    Button("Add to Upcoming…") { r.quickAdd() }.keyboardShortcut("n", modifiers: [.command])
                    // The side panel's Quick note: a line jotted down, kept on this Mac.
                    Button("Quick Note") { r.quickNote() }.keyboardShortcut("n", modifiers: [.command, .shift])
                }
            }
            CommandGroup(after: .appSettings) {
                if case .success(let r) = runtime, !r.needsOnboarding {
                    Button("Add Mail Account…") { r.showSettings(.accounts) }
                    Button("Models…") { r.showSettings(.models) }
                    Button("Sync Now") { r.syncNow() }.keyboardShortcut("r", modifiers: [.command, .shift])
                    // Ask an Agent…: Agents opens with the keyboard in the bar of the agent used last. Hand to agent (⇧A)
                    // passes an item, in place on the item itself. There is no separate window.
                    // Only with an agent here or in use (HandoverAvailability): no agents, no menu item.
                    if r.showsSendToAgent {
                        Button("Ask an Agent…") { r.openSendToAgent() }.keyboardShortcut("k", modifiers: [.command, .shift])
                    }
                }
            }
            // Developer only (Debug builds, or the CounterphaseReplayOnboarding defaults flag): the onboarding flow again,
            // over the data that is there. Nothing is saved until its last step is finished. Then the prototype's
            // teaching, only when its folder is on this Mac (it left first run on 3 December 2026).
            // Replacing .help drops the standard "Counterphase Help" item: there is no help book, and the help pages
            // were taken off the site on 4 December 2026. The app explains itself on hover.
            CommandGroup(replacing: .help) {
                if case .success(let r) = runtime {
                    // Owner, 4 December 2026: an email to the maker, sent only on Send; diagnostics off by default.
                    ReportProblemCommand { r.reportProblem() }
                    ReplayOnboardingCommand(enabled: !r.needsOnboarding)
                    BringYourTeachingCommand(enabled: !r.needsOnboarding) { r.showSettings(.you) }
                }
            }
            // Item (7 December 2026): the selected or open item's commands, from the same list as its bar, hover set and
            // right-click menu. Titles show the plain keys; those work in the window and are never menu shortcuts.
            CommandMenu("Item") {
                if case .success(let r) = runtime, !r.needsOnboarding { ItemMenuCommands(shell: r.shell) }
            }
            // R2-D: the toggles that used to sit at the sidebar foot. The plain keys (1–9 in the menu's order, ]) still work in the window.
            CommandGroup(after: .sidebar) {
                if case .success(let r) = runtime, !r.needsOnboarding {
                    Button("Show or Hide Side Panel") { r.toggleSidePanel() }.keyboardShortcut("]", modifiers: [.command])
                    Divider()
                    // In the left menu's order: ⌘1 is the top tab, as the plain 1 is (Shell/SidebarOrder.swift).
                    ForEach(r.menuTabs, id: \.self) { tab in
                        if let key = r.menuKey(tab) {
                            Button(tab.menuTitle) { r.select(tab) }.keyboardShortcut(KeyEquivalent(key), modifiers: [.command])
                        } else {
                            Button(tab.menuTitle) { r.select(tab) }
                        }
                    }
                }
            }
        }

        // ⌘, opens it; the shell's menu links and the commands above open it on a pane.
        Settings {
            switch runtime {
            case .success(let r): CounterphaseSettingsScene(runtime: r)
            case .failure(let e): CounterphaseStartupFailure(reason: e.reason)
            }
        }
        // At least the view's minimum size (860 × 620), free to grow; it opens at the view's ideal size.
        .windowResizability(.contentMinSize)

        Window("Acknowledgements", id: AcknowledgementsView.windowID) {
            AcknowledgementsView()
        }
        .defaultSize(width: 720, height: 540)
        .commandsRemoved()
    }
}

struct StartupError: Error {
    var reason: String
}

/// Help → Report a Problem…: the sheet hangs off the main window, so with every window closed it opens one first.
private struct ReportProblemCommand: View {
    @Environment(\.openWindow) private var openWindow
    var report: () -> Void

    var body: some View {
        Button("Report a Problem…") {
            // SwiftUI names the primary WindowGroup's windows "main-…".
            let main = NSApp.windows.first {
                guard let id = $0.identifier?.rawValue, id == "main" || id.hasPrefix("main-") else { return false }
                return $0.canBecomeMain && ($0.isVisible || $0.isMiniaturized)
            }
            if let main { main.makeKeyAndOrderFront(nil) } else { openWindow(id: "main") }
            report()
        }
    }
}
