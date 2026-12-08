// "Where Counterphase keeps files": the onboarding step and the sheet on the first save or hand-over, with the same
// three choices. It replaces the bare folder panel, which once opened in an agents' drop folder and led to a wrong grant.

import SwiftUI
#if os(macOS)
import AppKit
#endif

/// The three choices, with the default folder's tree. `choose` runs the choice; `chosen` marks the one taken.
struct FolderChoices: View {
    @Environment(\.apPalette) private var p
    var tint: Color
    var chosen: FolderSetupChoice?
    var choose: (FolderSetupChoice) -> Void

    /// One row: the choice its button runs, and what it says.
    struct Option: Hashable {
        var choice: FolderSetupChoice
        var symbol: String
        var title: String
        var badge: String?
        var detail: String
    }

    static let options: [Option] = [
        Option(choice: .useDefault, symbol: "folder.badge.plus", title: "Use ~/Documents/Counterphase", badge: "Recommended",
               detail: "Counterphase makes the folder, with one subfolder for each kind of file."),
        Option(choice: .chooseAnother, symbol: "folder", title: "Choose another…",
               detail: "Any folder you pick; the same three subfolders go inside it."),
        Option(choice: .obsidian, symbol: "books.vertical", title: "Use an Obsidian vault…",
               detail: "Notes and summaries go to a folder in your vault. Hand-overs and highlights stay in ~/Documents/Counterphase."),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Self.options, id: \.choice) { o in
                option(o) {
                    if o.choice == .useDefault { tree }
                }
            }
        }
    }

    private var tree: some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(FileRole.allCases) { role in
                HStack(spacing: 6) {
                    Image(systemName: "folder").font(.system(size: 11)).foregroundStyle(tint)
                    Text(role.subfolder + "/").font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text)
                    Text(role.help).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                }
            }
        }
        .padding(.leading, 2)
    }

    private func option<Extra: View>(_ o: Option, @ViewBuilder extra: () -> Extra) -> some View {
        let on = chosen == o.choice
        let shape = RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
        return Button { choose(o.choice) } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: o.symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(tint)
                    .frame(width: 32, height: 32).background(RoundedRectangle(cornerRadius: APRadius.tile).fill(tint.opacity(0.15)))
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(o.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).fixedSize()
                        if let badge = o.badge {
                            Text(badge).font(.system(size: 11, weight: .semibold)).foregroundStyle(tint).lineLimit(1).fixedSize()
                                .padding(.horizontal, 7).padding(.vertical, 2).background(Capsule().fill(tint.opacity(0.14)))
                        }
                        Spacer(minLength: 0)
                        if on { Image(systemName: "checkmark.circle.fill").foregroundStyle(tint) }
                    }
                    Text(o.detail).font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                    extra()
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(shape.fill(on ? tint.opacity(p.isDark ? 0.12 : 0.07) : p.card))
            .overlay(shape.strokeBorder(on ? tint.opacity(0.5) : p.line))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The sheet on the first save or hand-over.
struct FolderSetupSheet: View {
    @Environment(\.apPalette) private var p
    var reason: String
    var done: (FolderSetupChoice?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 8) {
                Image(systemName: "folder").foregroundStyle(p.voice)
                Text("Where Counterphase keeps files").font(.system(size: 16, weight: .semibold)).foregroundStyle(p.ink)
                InfoHover(text: "Counterphase only adds files to these folders; it never reads or changes your other files. Change them later in Settings → Accounts.")
                Spacer(minLength: 0)
            }
            if !reason.isEmpty { Text(reason).font(.system(size: 12.5)).foregroundStyle(p.dim) }
            FolderChoices(tint: p.voice, chosen: nil) { done($0) }
            HStack {
                Spacer()
                PillButton("Cancel", key: "esc") { done(nil) }.fixedSize().keyboardShortcut(.cancelAction)
            }
        }
        .padding(20)
        .frame(width: 520)
        .background(p.background)
    }
}

/// The sheet's answer, given once. Choosing, Cancel, Esc and the window closing all call `finish`; only the first
/// counts, so the waiting caller resumes exactly once.
@MainActor
final class FolderSetupReply {
    private var continuation: CheckedContinuation<FolderSetupChoice?, Never>?
    private var answer: FolderSetupChoice??

    /// Calls `present`, then waits for the first `finish`. An answer given during `present` is kept.
    func wait(present: () -> Void) async -> FolderSetupChoice? {
        await withCheckedContinuation { c in
            continuation = c
            present()
            if let answer { resume(answer) }
        }
    }

    /// True for the call that answered; false for every later one.
    @discardableResult
    func finish(_ choice: FolderSetupChoice?) -> Bool {
        guard answer == nil else { return false }
        answer = .some(choice)
        if continuation != nil { resume(choice) }
        return true
    }

    private func resume(_ choice: FolderSetupChoice?) {
        let c = continuation
        continuation = nil
        c?.resume(returning: choice)
    }
}

#if os(macOS)
/// Presents the sheet and returns the choice, without a nested modal run loop. SwiftUI queues a button's action
/// until the action that is running finishes; `NSApp.runModal` inside a SwiftUI action never finishes, so the
/// sheet's own buttons never ran (3 December 2026). The sheet attaches to the window the reader is in; with no
/// such window it is a small key panel. The follow-up folder panel opens after the sheet has gone.
@MainActor
enum FolderSetupWindow {
    /// The sheet on screen, if any; a second request brings it forward and returns nil.
    private static var current: FolderSetupSession?

    static func choose(reason: String) async -> FolderSetupChoice? {
        if let current {
            current.panel.makeKeyAndOrderFront(nil)
            return nil
        }
        let session = FolderSetupSession(reason: reason)
        current = session
        defer { if current === session { current = nil } }
        return await session.reply.wait { session.present(on: Self.parent()) }
    }

    /// The window the reader is in, by the shared rule (the Settings window when the request came from there, or when
    /// no window is key), when a sheet can sit on it. It was `keyWindow ?? mainWindow`: with no key window, after a
    /// picker or a permission prompt, that was the main window, and the sheet pulled it in front of Settings.
    private static func parent() -> NSWindow? {
        guard let w = WindowAnchor.current(), w.attachedSheet == nil else { return nil }
        return w
    }
}

/// The panel: Esc cancels, and it can always become key.
final class FolderSetupPanel: NSPanel {
    var onCancel: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { onCancel?() }
}

/// One showing of the sheet: the panel, sized to its content, and its single reply.
@MainActor
final class FolderSetupSession: NSObject, NSWindowDelegate {
    static let width: CGFloat = 520
    let reply = FolderSetupReply()
    let panel: FolderSetupPanel
    private var done = false

    init(reason: String) {
        panel = FolderSetupPanel(contentRect: NSRect(x: 0, y: 0, width: Self.width, height: 300),
                                 styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: true)
        super.init()
        // The sheet draws its own header: no title-bar title or buttons above it.
        panel.title = "Where Counterphase keeps files"
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { panel.standardWindowButton(b)?.isHidden = true }
        panel.isReleasedWhenClosed = false
        panel.isMovableByWindowBackground = true
        panel.delegate = self
        panel.onCancel = { [weak self] in self?.finish(nil) }
        let host = NSHostingController(rootView: FolderSetupSheet(reason: reason) { [weak self] in self?.finish($0) }
            .counterphaseTheme())
        // The window follows the content's own size (Auto Layout), so nothing is clipped, now or after a change.
        host.sizingOptions = [.intrinsicContentSize, .preferredContentSize]
        // The title bar is hidden: no 32 pt safe-area inset under it, which pushed the content down past the bottom.
        host.safeAreaRegions = []
        panel.contentViewController = host
        // Measured once laid out inside the window, then again in case the new size changed the layout.
        for _ in 0..<2 {
            panel.contentView?.layoutSubtreeIfNeeded()
            let fit = host.view.fittingSize
            guard abs(panel.frame.height - fit.height) > 0.5 else { break }   // full-size content: frame = content
            panel.setContentSize(NSSize(width: Self.width, height: ceil(fit.height)))
        }
    }

    func present(on parent: NSWindow?) {
        if let parent {
            parent.beginSheet(panel) { [weak self] _ in self?.finish(nil) }
        } else {
            panel.level = .modalPanel
            panel.center()
            NSApp.activate()
            panel.makeKeyAndOrderFront(nil)
        }
    }

    /// The first answer wins; the sheet goes before the caller resumes, so a folder panel can follow.
    func finish(_ choice: FolderSetupChoice?) {
        // Ending the sheet calls its completion handler, which comes back here: `done` is set first.
        guard !done else { return }
        done = true
        dismiss()
        reply.finish(choice)
    }

    private func dismiss() {
        if let parent = panel.sheetParent { parent.endSheet(panel) } else { panel.orderOut(nil) }
    }

    func windowWillClose(_ notification: Notification) { finish(nil) }
}
#endif
