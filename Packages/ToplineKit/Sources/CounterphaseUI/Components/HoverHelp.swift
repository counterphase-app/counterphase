// Hover text that shows (3 December 2026). Marc saw no tooltips on the reader's icon pills although every pill set
// `.help`. The text was there: SwiftUI's tooltip manager returns the right string at every pill of the Feeds reader
// (checked by asking it point by point). What fails is showing it: SwiftUI shows `.help` through one dynamic tooltip
// tracker for the whole hosting view, which waits for the pointer to rest while the view stays unchanged, and the
// pills redraw as the pointer enters them (their hover colour), as does the reader around them. AppKit's own
// tooltips, a rectangle per control registered with the window, do not depend on SwiftUI's redraws, so pills and
// icon buttons use them:
//
// - `apHelp(_:)` on a control. Inside an `apHelpHost()` (each `ActionBar` and `AdaptivePillRow`) it only reports its
//   frame and text; the host keeps one small AppKit view with a tooltip rectangle per control, so a list of cards
//   adds one view per bar, not one per pill. Outside a host it puts one tiny AppKit view behind the control.
// - The AppKit views never take a click (hit testing passes through). In an image render (`apStaticRendering`) they
//   are left out and plain `.help` is used.

import SwiftUI
#if os(macOS)
import AppKit
#endif

/// One control's hover text and frame, reported to the nearest `apHelpHost()`.
struct APHelpItem {
    var anchor: Anchor<CGRect>
    var text: String
}

struct APHelpKey: PreferenceKey {
    static let defaultValue: [APHelpItem] = []
    static func reduce(value: inout [APHelpItem], nextValue: () -> [APHelpItem]) { value.append(contentsOf: nextValue()) }
}

/// A tooltip rectangle in the host's coordinates (top-left origin).
struct APHelpRect: Equatable {
    var rect: CGRect
    var text: String
}

private struct HelpHostedKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// A host above collects the controls' hover text (`apHelpHost()`).
    var apHelpHosted: Bool {
        get { self[HelpHostedKey.self] }
        set { self[HelpHostedKey.self] = newValue }
    }
}

extension View {
    /// Hover text that shows: AppKit's tooltip for this control (see the file's note).
    func apHelp(_ text: String) -> some View { modifier(APHelp(text: text)) }

    /// Collects the hover text of the controls below into one AppKit view. Popovers and sheets below are not covered:
    /// their controls fall back to a view each.
    func apHelpHost() -> some View { modifier(APHelpHost()) }
}

struct APHelp: ViewModifier {
    @Environment(\.apHelpHosted) private var hosted
    @Environment(\.apStaticRendering) private var staticRendering
    var text: String

    func body(content: Content) -> some View {
        #if os(macOS)
        if staticRendering || text.isEmpty {
            content.help(text)
        } else if hosted {
            content.anchorPreference(key: APHelpKey.self, value: .bounds) { [APHelpItem(anchor: $0, text: text)] }
        } else {
            content.background(ToolTipRegions(regions: [APHelpRect(rect: .infinite, text: text)]))
        }
        #else
        content.help(text)
        #endif
    }
}

struct APHelpHost: ViewModifier {
    @Environment(\.apStaticRendering) private var staticRendering

    func body(content: Content) -> some View {
        #if os(macOS)
        if staticRendering {
            content.environment(\.apHelpHosted, false)
        } else {
            content
                .environment(\.apHelpHosted, true)
                .backgroundPreferenceValue(APHelpKey.self) { items in
                    GeometryReader { g in
                        ToolTipRegions(regions: items.map { APHelpRect(rect: g[$0.anchor], text: $0.text) })
                    }
                }
                .transformPreference(APHelpKey.self) { $0 = [] }   // a host further up does not add them again
        }
        #else
        content
        #endif
    }
}

#if os(macOS)
/// A transparent AppKit view holding tooltip rectangles; `.infinite` means its whole bounds.
struct ToolTipRegions: NSViewRepresentable {
    var regions: [APHelpRect]

    func makeNSView(context: Context) -> ToolTipView {
        let v = ToolTipView()
        v.set(regions)
        return v
    }

    func updateNSView(_ v: ToolTipView, context: Context) { v.set(regions) }
}

/// Never hit: clicks and hover go to the SwiftUI controls above. Tooltip rectangles are re-registered only when a
/// control's frame or text changes, never on a redraw, so a pause over a control always shows its text.
final class ToolTipView: NSView, NSViewToolTipOwner {
    private(set) var regions: [APHelpRect] = []

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func setFrameSize(_ newSize: NSSize) {
        let changed = newSize != frame.size
        super.setFrameSize(newSize)
        if changed, regions.contains(where: { $0.rect.isInfinite }) { install() }
    }

    func set(_ new: [APHelpRect]) {
        guard new != regions else { return }
        regions = new
        install()
    }

    private func install() {
        removeAllToolTips()
        for (i, r) in regions.enumerated() where !r.text.isEmpty {
            let rect = r.rect.isInfinite ? bounds : r.rect
            guard rect.width > 0, rect.height > 0 else { continue }
            addToolTip(rect, owner: self, userData: UnsafeMutableRawPointer(bitPattern: i + 1))
        }
    }

    /// The text for a point, as AppKit asks for it (and as the tests do).
    func text(at point: CGPoint) -> String? {
        regions.last { ($0.rect.isInfinite ? bounds : $0.rect).contains(point) && !$0.text.isEmpty }?.text
    }

    /// AppKit asks the owner for a rectangle's string when it is about to show it.
    func view(_ view: NSView, stringForToolTip tag: NSView.ToolTipTag, point: NSPoint, userData data: UnsafeMutableRawPointer?) -> String {
        let i = Int(bitPattern: data) - 1
        return regions.indices.contains(i) ? regions[i].text : ""
    }
}
#endif
