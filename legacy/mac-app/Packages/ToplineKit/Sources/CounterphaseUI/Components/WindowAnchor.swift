// Which window a sheet, file panel or sign-in sheet attaches to, and the Settings window itself.
//
// 3 December 2026: Settings closed or slipped behind the main window after a folder grant, a source sign-in or a
// permission prompt. Sheets were anchored on `NSApp.keyWindow ?? NSApp.windows.first` (the folder sheet on
// `keyWindow ?? mainWindow`), and file panels ran as free modal panels. With no key window, after a picker or a
// prompt, `windows.first` and `mainWindow` are the main window, so the sheet went there and brought it to the front,
// over Settings. Now Settings flows anchor on the Settings window, every anchor follows one rule, and panels opened in
// Settings are sheets on it.

import SwiftUI
#if os(macOS)
import AppKit
#endif

/// What the anchor rule needs to know about a window.
struct AnchorWindowFacts: Equatable, Sendable {
    /// On screen and not minimised.
    var visible: Bool
    /// Has a title bar: a document or Settings window, not a borderless overlay.
    var titled: Bool
    /// A panel or a sheet (an open panel, the folder-setup sheet, Send to agent): never a parent for another sheet.
    var panel: Bool

    init(visible: Bool, titled: Bool = true, panel: Bool = false) {
        self.visible = visible; self.titled = titled; self.panel = panel
    }
}

enum WindowAnchor {
    /// The window to attach to. In order: the Settings window when the flow belongs to Settings and it is open; the key
    /// window, when it is an ordinary window; the window a key sheet or panel belongs to; Settings when it is open; the
    /// main window; the frontmost ordinary window. Never simply the first window the app made, which is the main window
    /// whatever is in front.
    static func pick<W: AnyObject>(key: W?, keyParent: W?, settings: W?, main: W?, ordered: [W], preferSettings: Bool,
                                   facts: (W) -> AnchorWindowFacts) -> W? {
        func ordinary(_ w: W?) -> W? {
            guard let w else { return nil }
            let f = facts(w)
            return f.visible && f.titled && !f.panel ? w : nil
        }
        // Settings counts when it is on screen, whatever kind of window SwiftUI made for it.
        let openSettings = settings.flatMap { facts($0).visible ? $0 : nil }
        if preferSettings, let openSettings { return openSettings }
        if let w = ordinary(key) { return w }
        if let w = ordinary(keyParent) { return w }
        if let openSettings { return openSettings }
        if let w = ordinary(main) { return w }
        for w in ordered { if let w = ordinary(w) { return w } }
        return nil
    }
}

#if os(macOS)
extension WindowAnchor {
    /// The live window by the rule; `preferSettings` for flows started in Settings (a folder grant, a sign-in).
    @MainActor static func current(preferSettings: Bool = false) -> NSWindow? {
        guard let app = NSApp else { return nil }
        let key = app.keyWindow
        return pick(key: key, keyParent: key?.sheetParent ?? key?.parent, settings: SettingsWindow.current,
                    main: app.mainWindow, ordered: app.orderedWindows, preferSettings: preferSettings, facts: facts(of:))
    }

    @MainActor static func facts(of w: NSWindow) -> AnchorWindowFacts {
        AnchorWindowFacts(visible: w.isVisible && !w.isMiniaturized, titled: w.styleMask.contains(.titled),
                          panel: w is NSPanel || w.isSheet)
    }
}

/// The Settings window, once SwiftUI has made it. Weak: SwiftUI owns it.
@MainActor
enum SettingsWindow {
    private(set) static weak var current: NSWindow?

    static func adopt(_ window: NSWindow) {
        current = window
        // Stays on screen when another app (a sign-in, System Settings, a permission prompt) comes forward.
        window.hidesOnDeactivate = false
        keepAboveMainWindow()
    }

    private static var watching = false

    /// While Counterphase is in front, Settings floats above its main window, so a click or a drag in the main window
    /// (resizing the side panel, trying a change) no longer hides it behind (Marc, 3 December 2026: "resizing the side
    /// panel closed Settings"). When another app comes forward it goes back to a normal window, never above other apps.
    static func keepAboveMainWindow() {
        applyLevel(active: NSApp?.isActive ?? true)
        guard !watching else { return }
        watching = true
        let centre = NotificationCenter.default
        centre.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { applyLevel(active: true) }
        }
        centre.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { applyLevel(active: false) }
        }
    }

    private static func applyLevel(active: Bool) {
        guard let w = current, w.isVisible else { return }
        let level: NSWindow.Level = active ? .floating : .normal
        if w.level != level { w.level = level }
    }
}

/// Finds the window it is placed in and records it as the Settings window. Put in the Settings scene's background.
struct SettingsWindowReader: NSViewRepresentable {
    func makeNSView(context: Context) -> ReaderView { ReaderView() }
    func updateNSView(_ nsView: ReaderView, context: Context) {}

    final class ReaderView: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { SettingsWindow.adopt(window) }
        }
    }
}

/// Open and save panels that give focus back to the window they were opened from.
@MainActor
enum FilePanels {
    /// A sheet on the anchor window (Settings first when `preferSettings` and it is open), then `done` with the chosen
    /// URL, or nil on Cancel. With no window free for a sheet it runs as its own panel, as `runModal` below.
    static func present(_ panel: NSSavePanel, preferSettings: Bool = true, done: @escaping @MainActor (URL?) -> Void) {
        guard let window = WindowAnchor.current(preferSettings: preferSettings), window.attachedSheet == nil else {
            done(runModal(panel))
            return
        }
        panel.beginSheetModal(for: window) { response in
            MainActor.assumeIsolated { done(response == .OK ? panel.url : nil) }
        }
    }

    /// The panel on its own, for callers that need the answer at once. Afterwards the window that was in front (the
    /// Settings window when it was) is made key again, so AppKit does not hand focus to the main window instead.
    static func runModal(_ panel: NSSavePanel) -> URL? {
        let back = WindowAnchor.current()
        let response = panel.runModal()
        if let back, back.isVisible, NSApp?.keyWindow !== back { back.makeKeyAndOrderFront(nil) }
        return response == .OK ? panel.url : nil
    }
}
#endif
