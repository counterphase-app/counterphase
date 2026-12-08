// Shared drag-and-drop sorting infrastructure across Mail, Feeds and the Brief.
//
// Performance contract (respecting `aDragStepLaysTheListOutWithoutRebuildingIt`):
// - Hover highlight state lives strictly inside each target view's own `@State private var targeted = false`.
// - `DragSortCoordinator` is intentionally NOT `@Observable`: `DropDelegate.validateDrop` and `dropEntered` read it
//   synchronously so invalid targets never light up, without causing SwiftUI to observe or rebuild any list view.
// - `DragSortDockState` is observed ONLY by the small floating drop-target dock overlay (never by list rows or list
//   containers), so empty or off-screen sections stay reachable during a drag with zero row rebuilds.

import SwiftUI
import AppKit
import UniformTypeIdentifiers
import CounterphaseCore

/// What is currently being dragged across Counterphase's sorted lists.
public enum DragSortPayload: Equatable, Sendable {
    case mail([Int64])
    case feed([Int64])
    case briefMail(Int64)

    public static let mailPrefix = "mail-sort:"
    public static let feedPrefix = "feed-sort:"
    public static let briefMailPrefix = "brief-mail-sort:"

    public var encoded: String {
        switch self {
        case .mail(let ids): Self.mailPrefix + ids.map(String.init).joined(separator: ",")
        case .feed(let ids): Self.feedPrefix + ids.map(String.init).joined(separator: ",")
        case .briefMail(let id): Self.briefMailPrefix + String(id)
        }
    }

    public static func decode(_ raw: String) -> DragSortPayload? {
        if raw.hasPrefix(mailPrefix) {
            let ids = parseIDs(raw.dropFirst(mailPrefix.count))
            return ids.isEmpty ? nil : .mail(ids)
        }
        if raw.hasPrefix(feedPrefix) {
            let ids = parseIDs(raw.dropFirst(feedPrefix.count))
            return ids.isEmpty ? nil : .feed(ids)
        }
        if raw.hasPrefix(briefMailPrefix), let id = Int64(raw.dropFirst(briefMailPrefix.count)) {
            return .briefMail(id)
        }
        return nil
    }

    private static func parseIDs(_ slice: Substring) -> [Int64] {
        let parts = slice.split(separator: ",")
        let ids = parts.compactMap { Int64($0) }
        return ids.count == parts.count ? ids : []
    }
}

/// Non-observable active drag tracker for synchronous `DropDelegate` validation with zero SwiftUI rebuilds.
@MainActor
public final class DragSortCoordinator {
    public static let shared = DragSortCoordinator()
    public private(set) var current: DragSortPayload?

    /// Reads the raw string from AppKit's drag pasteboard when `current` is nil (e.g. if a drag started without
    /// running our start hook or outlived the inactivity watcher during a three-finger drag pause). Overridable in tests.
    var dragPasteboardReader: @MainActor () -> String? = DragSortCoordinator.readSystemDragPasteboard

    private var generation: UInt64 = 0
    private var lastDropActivity: Date = .distantPast
    private var endMonitor: Any?
    private var watchTask: Task<Void, Never>?
    private var mouseUpTask: Task<Void, Never>?
    private var resignObserver: NSObjectProtocol?

    private init() {}

    /// Called lazily from `.draggable`'s `@autoclosure` payload when AppKit begins a drag session.
    /// Avoids relying on `.onAppear` inside `.draggable`'s offscreen preview snapshot (which does not fire
    /// reliably on macOS).
    public nonisolated static func startDrag(_ payload: DragSortPayload) -> String {
        let encoded = payload.encoded
        if Thread.isMainThread {
            MainActor.assumeIsolated { shared.begin(payload) }
        } else {
            Task { @MainActor in shared.begin(payload) }
        }
        return encoded
    }

    public func begin(_ payload: DragSortPayload) {
        generation &+= 1
        lastDropActivity = Date()
        current = payload
        DragSortDockState.shared.active = payload
        installEndWatchers(generation: generation)
    }

    /// Marks that AppKit is still actively delivering drag hover callbacks (keeps three-finger drags alive when
    /// `NSEvent.pressedMouseButtons` is 0).
    public func noteDropActivity() {
        lastDropActivity = Date()
    }

    /// The active Counterphase drag-sort payload, preferring `current` and falling back to AppKit's drag pasteboard.
    /// Returns nil when no Counterphase sort payload is being dragged (e.g. external text or sidebar tabs).
    public func activePayload() -> DragSortPayload? {
        if let current { return current }
        guard let raw = dragPasteboardReader() else { return nil }
        return DragSortPayload.decode(raw)
    }

    public func end() {
        guard current != nil || DragSortDockState.shared.active != nil else { return }
        generation &+= 1
        current = nil
        DragSortDockState.shared.active = nil
        removeEndWatchers()
    }

    private func end(ifGeneration matches: UInt64) {
        guard generation == matches else { return }
        end()
    }

    private static func readSystemDragPasteboard() -> String? {
        let pb = NSPasteboard(name: .drag)
        return pb.string(forType: .string)
            ?? pb.string(forType: NSPasteboard.PasteboardType(UTType.utf8PlainText.identifier))
    }

    private func installEndWatchers(generation gen: UInt64) {
        removeEndWatchers()
        endMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseUp, .keyDown]) { [weak self] event in
            if event.keyCode == 53 {
                Task { @MainActor [weak self] in self?.end(ifGeneration: gen) }
            } else if event.type == .leftMouseUp {
                // Defer past AppKit's drop delivery so a mouse-up monitor never clears `current` before `performDrop`.
                Task { @MainActor [weak self] in
                    guard let self, self.generation == gen else { return }
                    self.mouseUpTask?.cancel()
                    self.mouseUpTask = Task { @MainActor [weak self] in
                        try? await Task.sleep(for: .milliseconds(250))
                        self?.end(ifGeneration: gen)
                    }
                }
            }
            return event
        }
        resignObserver = NotificationCenter.default.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.end(ifGeneration: gen) }
        }
        // Fallback when a drag is cancelled outside the app window without resigning active.
        // Respects recent drop activity so trackpad three-finger drags (where pressedMouseButtons == 0) are never cut short.
        watchTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            while !Task.isCancelled, let self, self.generation == gen, self.current != nil {
                if NSEvent.pressedMouseButtons == 0, Date().timeIntervalSince(self.lastDropActivity) > 0.8 {
                    self.end(ifGeneration: gen)
                    break
                }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    private func removeEndWatchers() {
        if let endMonitor { NSEvent.removeMonitor(endMonitor); self.endMonitor = nil }
        if let resignObserver { NotificationCenter.default.removeObserver(resignObserver); self.resignObserver = nil }
        watchTask?.cancel()
        watchTask = nil
        mouseUpTask?.cancel()
        mouseUpTask = nil
    }
}

/// Observed ONLY by the small floating drop-target dock overlay (never by list views or rows).
@MainActor @Observable
public final class DragSortDockState {
    public static let shared = DragSortDockState()
    public var active: DragSortPayload?
    private init() {}
}

/// Native drag-lift card preview shown under the pointer while dragging an item.
struct DragLiftPreview: View {
    @Environment(\.apPalette) private var p
    var title: String
    var subtitle: String
    var count: Int = 1
    var tint: Color

    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(tint).frame(width: 8, height: 8)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                if !subtitle.isEmpty {
                    Text(subtitle).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
                }
            }
            .frame(maxWidth: 220, alignment: .leading)
            if count > 1 {
                Text("\(count)").font(.system(size: 11, weight: .bold)).foregroundStyle(.white)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Capsule().fill(tint))
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(tint.opacity(0.6), lineWidth: 1.5))
        .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
    }
}

/// Isolated highlight ring, overlay tint, and optional target pill drawn ONLY on the hovered drop target.
/// Uses an overlay tint (not only background) so opaque row/group cards highlight clearly as well as headers.
struct DropTargetHighlight: ViewModifier {
    @Environment(\.apPalette) private var p
    var active: Bool
    var tint: Color
    var radius: CGFloat = 10
    var badge: String? = nil

    func body(content: Content) -> some View {
        content
            .overlay {
                if active {
                    RoundedRectangle(cornerRadius: radius, style: .continuous)
                        .fill(tint.opacity(p.isDark ? 0.16 : 0.10))
                        .allowsHitTesting(false)
                }
            }
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(active ? tint.opacity(0.85) : .clear, lineWidth: 2)
                    .allowsHitTesting(false)
            )
            .overlay(alignment: .trailing) {
                if active, let badge {
                    Text(badge)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(Capsule().fill(tint))
                        .padding(.trailing, 8)
                        .allowsHitTesting(false)
                }
            }
            .animation(.easeOut(duration: 0.12), value: active)
    }
}
