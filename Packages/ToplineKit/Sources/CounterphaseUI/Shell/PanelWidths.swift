// Resizable side panels (owner, 3 December 2026): the menu column, the Summary panel and Tracking each keep a width
// the user drags on their divider. Widths are per panel (not per tab), clamped to the panel's limits, saved when a drag
// ends and restored on launch. The content column never drops below `PanelLayout.contentMin` while room allows: on a
// small window the right-hand panel gives way first, then the menu. Double-clicking a divider resets that panel.
// Every tab's list beside its reader (Mail, Feeds, Reading list) is a panel too, each with its own saved width, drawn by
// the one `ListDetailSplit` (Shell/ListDetailSplit.swift); in those tabs the right-hand panel also gives way to keep
// the two panes (`SplitLayout.floor`) while that is possible.

import SwiftUI
import AppKit

/// A panel the user can resize.
public enum ResizablePanel: String, CaseIterable, Sendable {
    case menu, summary, tracking
    /// Mail's list beside the reader.
    case mailList
    /// Feeds' list beside the reader (shared Mail's width until 3 December 2026; a saved Mail width seeds it once).
    case feedList
    /// The Reading list beside the item.
    case readingList
    /// The Agents page's list beside the selected agent (4 December 2026).
    case agentList

    public var limits: PanelLimits {
        switch self {
        case .menu: PanelLimits(standard: 184, min: 170, max: 300)
        case .summary: PanelLimits(standard: 360, min: 320, max: 640)
        case .tracking: PanelLimits(standard: 300, min: 260, max: 480)
        case .mailList, .feedList: PanelLimits(standard: 420, min: 340, max: 600)
        case .readingList: PanelLimits(standard: 440, min: 320, max: 620)
        case .agentList: PanelLimits(standard: 300, min: 248, max: 400)
        }
    }

    /// The UserDefaults key the width is kept under.
    var defaultsKey: String { "counterphase.panelWidth.\(rawValue)" }

    /// Where a width with nothing saved yet starts from: Feeds' list used Mail's width before it had its own.
    var seed: ResizablePanel? { self == .feedList ? .mailList : nil }
}

public struct PanelLimits: Equatable, Sendable {
    public let standard: CGFloat
    public let min: CGFloat
    public let max: CGFloat

    public func clamp(_ w: CGFloat) -> CGFloat {
        guard w.isFinite else { return standard }
        return Swift.min(max, Swift.max(min, w))
    }
}

/// The pure maths: which widths fit a window. Tested without a view.
public enum PanelLayout {
    /// The content column's floor.
    public static let contentMin: CGFloat = 420
    /// The 1 pt divider lines between columns.
    public static let divider: CGFloat = 1

    /// The widths to draw for a window `window` wide, given the stored menu width and the right-hand panel beside the
    /// content (nil when none). Each is first clamped to its limits; when the content would drop below `contentMin`, the
    /// right-hand panel shrinks towards its minimum, then the menu. Neither goes below its minimum: on a window too small
    /// for all three the content takes what is left. A window width of zero (not yet measured) leaves the widths as stored.
    /// `preferred` is a wider floor the content would like (Mail's two panes): the right-hand panel gives way for it too,
    /// but only when that reaches it; the menu never does.
    public static func fit(window: CGFloat, menu: CGFloat, right: (width: CGFloat, limits: PanelLimits)?,
                           preferred: CGFloat = contentMin) -> (menu: CGFloat, right: CGFloat?) {
        var m = ResizablePanel.menu.limits.clamp(menu)
        var r = right.map { $0.limits.clamp($0.width) }
        guard window > 0 else { return (m, r) }
        let dividers = divider * (r == nil ? 1 : 2)
        let floor = Swift.max(contentMin, reachable(preferred, window: window, others: m + dividers, right: right?.limits))
        var over = m + (r ?? 0) + dividers + floor - window
        if over > 0, let current = r, let limits = right?.limits {
            let give = Swift.min(over, current - limits.min)
            r = current - give
            over -= give
        }
        over = m + (r ?? 0) + dividers + contentMin - window
        if over > 0 {
            let give = Swift.min(over, m - ResizablePanel.menu.limits.min)
            m -= give
        }
        return (m, r)
    }

    /// The widest a panel may be dragged to now: its maximum, or what leaves the content its floor (never below its
    /// minimum). `others` is the width the other columns and dividers already take; `preferred` as in `fit`.
    public static func dragMax(_ panel: ResizablePanel, window: CGFloat, others: CGFloat,
                               preferred: CGFloat = contentMin) -> CGFloat {
        let limits = panel.limits
        guard window > 0 else { return limits.max }
        let floor = Swift.max(contentMin, reachable(preferred, window: window, others: others, right: limits))
        return Swift.max(limits.min, Swift.min(limits.max, window - others - floor))
    }

    /// `preferred` when the content can have it with the right-hand panel at its minimum; otherwise the plain floor.
    static func reachable(_ preferred: CGFloat, window: CGFloat, others: CGFloat, right: PanelLimits?) -> CGFloat {
        guard preferred > contentMin else { return contentMin }
        return others + (right?.min ?? 0) + preferred <= window ? preferred : contentMin
    }
}

/// The stored widths. Views read `effective…` widths through `ShellModel`; drags write here.
@MainActor @Observable
public final class PanelWidths {
    public private(set) var menu: CGFloat
    public private(set) var summary: CGFloat
    public private(set) var tracking: CGFloat
    public private(set) var mailList: CGFloat
    public private(set) var feedList: CGFloat
    public private(set) var readingList: CGFloat
    public private(set) var agentList: CGFloat
    /// The window's width, from the shell's geometry (0 until measured).
    public var window: CGFloat = 0
    /// The divider being dragged, for its highlight.
    public var dragging: ResizablePanel?
    @ObservationIgnored private let store: UserDefaults?

    /// Restores saved widths from `store` (nil keeps nothing: previews and most tests).
    public init(store: UserDefaults? = nil) {
        self.store = store
        func saved(_ p: ResizablePanel) -> CGFloat {
            let key = store?.object(forKey: p.defaultsKey) == nil ? p.seed?.defaultsKey ?? p.defaultsKey : p.defaultsKey
            guard let v = store?.object(forKey: key) as? Double else { return p.limits.standard }
            return p.limits.clamp(CGFloat(v))
        }
        menu = saved(.menu); summary = saved(.summary); tracking = saved(.tracking); mailList = saved(.mailList)
        feedList = saved(.feedList); readingList = saved(.readingList); agentList = saved(.agentList)
    }

    public subscript(_ panel: ResizablePanel) -> CGFloat {
        switch panel {
        case .menu: menu
        case .summary: summary
        case .tracking: tracking
        case .mailList: mailList
        case .feedList: feedList
        case .readingList: readingList
        case .agentList: agentList
        }
    }

    /// Sets a width (clamped to the panel's limits and to `max` when given). Not saved until `commit`.
    public func set(_ panel: ResizablePanel, _ width: CGFloat, max: CGFloat? = nil) {
        var w = panel.limits.clamp(width)
        if let max { w = Swift.max(panel.limits.min, Swift.min(w, max)) }
        guard w != self[panel] else { return }
        switch panel {
        case .menu: menu = w
        case .summary: summary = w
        case .tracking: tracking = w
        case .mailList: mailList = w
        case .feedList: feedList = w
        case .readingList: readingList = w
        case .agentList: agentList = w
        }
    }

    /// Saves a panel's width (at the end of a drag).
    public func commit(_ panel: ResizablePanel) {
        store?.set(Double(self[panel]), forKey: panel.defaultsKey)
    }

    /// Double-click on a divider: back to the default width, and nothing saved for it any more.
    public func reset(_ panel: ResizablePanel) {
        set(panel, panel.limits.standard)
        // A seeded panel keeps its standard explicitly, or the next launch would start it from the seed again.
        if panel.seed != nil { store?.set(Double(panel.limits.standard), forKey: panel.defaultsKey) }
        else { store?.removeObject(forKey: panel.defaultsKey) }
    }
}

extension ShellModel {
    /// The right-hand panel drawn beside the content (not over it), if any. The Summary panel wins; Tracking shows
    /// beside the content only while the window is wide.
    var besideContent: ResizablePanel? {
        if knowledge.panel != nil && !focus.isOpen { return .summary }
        if showsSidePanel && !narrow { return .tracking }
        return nil
    }

    /// The content's preferred floor: a tab with a list beside a reader keeps its two panes while the window allows.
    var contentPreferred: CGFloat { tab.splitPanel.map(SplitLayout.floor) ?? PanelLayout.contentMin }

    private var fitted: (menu: CGFloat, right: CGFloat?) {
        PanelLayout.fit(window: widths.window, menu: widths.menu,
                        right: besideContent.map { (widths[$0], $0.limits) }, preferred: contentPreferred)
    }

    /// The menu column's width as drawn.
    var menuWidth: CGFloat { fitted.menu }

    /// The Summary panel's width as drawn: beside the content, or at the right of focus reading (which covers the whole
    /// window, menu included).
    var summaryWidth: CGFloat {
        if focus.isOpen {
            return PanelLayout.fit(window: widths.window, menu: 0, right: (widths.summary, ResizablePanel.summary.limits)).right
                ?? widths.summary
        }
        return besideContent == .summary ? fitted.right ?? widths.summary : widths.summary
    }

    /// Tracking's width as drawn. Over the content on a narrow window it keeps its own width (the content is not squeezed).
    var trackingWidth: CGFloat {
        besideContent == .tracking ? fitted.right ?? widths.tracking : widths.tracking
    }

    /// The room Tracking gave up by stepping aside for a mail pushed over Mail's list (one column). Mail decides two
    /// panes or one as if Tracking were still there (3 December 2026): otherwise, wherever the tab is under 860 pt
    /// beside Tracking and over 900 pt without it, the freed room opens two panes, Tracking comes back, the tab is
    /// narrow again, and the layout flipped on every frame while a mail was open.
    var mailAside: CGFloat {
        guard tab == .mail, !narrow, sideOpen, knowledge.panel == nil, !trackingAllowedHere else { return 0 }
        let fit = PanelLayout.fit(window: widths.window, menu: widths.menu,
                                  right: (widths.tracking, ResizablePanel.tracking.limits), preferred: contentPreferred)
        return (fit.right ?? widths.tracking) + PanelLayout.divider
    }

    /// Dragging a divider: the new width, limited so the content keeps its floor.
    func resize(_ panel: ResizablePanel, to width: CGFloat) {
        let d = PanelLayout.divider
        let others: CGFloat
        switch panel {
        case .menu:
            others = d + (besideContent.map { self.width(of: $0) + d } ?? 0)
        case .summary where focus.isOpen:
            others = d                                        // focus reading covers the menu
        case .tracking where narrow:
            others = d                                        // over the content: nothing is squeezed
        case .summary, .tracking:
            others = menuWidth + 2 * d
            widths.set(panel, width, max: PanelLayout.dragMax(panel, window: widths.window, others: others,
                                                              preferred: contentPreferred))
            return
        case .mailList, .feedList, .readingList, .agentList:
            widths.set(panel, width)                          // the tab clamps it to its own width (ListDetailSplit)
            return
        }
        widths.set(panel, width, max: PanelLayout.dragMax(panel, window: widths.window, others: others))
    }

    func width(of panel: ResizablePanel) -> CGFloat {
        switch panel {
        case .menu: menuWidth
        case .summary: summaryWidth
        case .tracking: trackingWidth
        case .mailList, .feedList, .readingList, .agentList: widths[panel]
        }
    }
}

// MARK: - Divider

/// A 1 pt divider line with a 6 pt drag handle over it: the resize cursor on hover, a soft highlight while dragging,
/// double-click to reset. `edge` is where the panel sits relative to the divider: `.leading` for the menu (dragging
/// right widens it), `.trailing` for the right-hand panels (dragging left widens them).
struct PanelDivider: View {
    @Environment(\.apPalette) private var p
    var widths: PanelWidths
    var panel: ResizablePanel
    var edge: HorizontalEdge
    /// The panel's width as drawn, when a drag starts.
    var current: @MainActor () -> CGFloat
    /// A drag's new width; the owner clamps it.
    var resize: @MainActor (CGFloat) -> Void
    /// The drag ended, before the width is saved: a split that drags a width of its own writes it to `widths` here.
    var end: (@MainActor () -> Void)?
    @State private var start: CGFloat?
    @State private var hover = false
    @State private var cursorPushed = false

    /// A shell panel (the menu, Summary, Tracking): the shell clamps it so the content keeps its floor.
    init(shell: ShellModel, panel: ResizablePanel, edge: HorizontalEdge) {
        self.init(widths: shell.widths, panel: panel, edge: edge, current: { shell.width(of: panel) },
                  resize: { shell.resize(panel, to: $0) })
    }

    init(widths: PanelWidths, panel: ResizablePanel, edge: HorizontalEdge, current: @escaping @MainActor () -> CGFloat,
         resize: @escaping @MainActor (CGFloat) -> Void, end: (@MainActor () -> Void)? = nil) {
        self.widths = widths
        self.panel = panel
        self.edge = edge
        self.current = current
        self.resize = resize
        self.end = end
    }

    var body: some View {
        let lit = start != nil || widths.dragging == panel
        Rectangle().fill(lit ? p.voice.opacity(0.55) : hover ? p.voice.opacity(0.25) : p.line)
            .frame(width: PanelLayout.divider)
            .frame(maxHeight: .infinity)
            .overlay {
                Color.clear
                    .frame(width: 6)
                    .frame(maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .onHover { inside in
                        hover = inside
                        resizeCursor(inside || start != nil)
                    }
                    .onTapGesture(count: 2) { widths.reset(panel) }
                    .gesture(drag)
                    .help("Drag to resize. Double-click for the standard width.")
                    .accessibilityHidden(true)
            }
            .zIndex(1)
            .onDisappear { resizeCursor(false); hover = false; start = nil }
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .onChanged { g in
                if start == nil { start = current(); widths.dragging = panel }
                let delta = edge == .leading ? g.translation.width : -g.translation.width
                resize((start ?? 0) + delta)
            }
            .onEnded { _ in
                start = nil
                end?()
                widths.dragging = nil
                widths.commit(panel)
                resizeCursor(hover)
            }
    }

    /// One push per pop, however hover and the drag interleave.
    private func resizeCursor(_ on: Bool) {
        if on, !cursorPushed { NSCursor.resizeLeftRight.push(); cursorPushed = true }
        if !on, cursorPushed { NSCursor.pop(); cursorPushed = false }
    }
}
