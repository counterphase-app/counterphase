// A list beside its reader, the same on every tab that has one (owner, 3 December 2026: "please make sure this is
// possible on every tab/page"). Mail, Feeds and the Reading list draw their two panes with `ListDetailSplit`: the list
// on the left at a width the user drags on the divider (resize cursor on hover, double-click for the standard width),
// the reader on the right. Each tab keeps its own width (`ResizablePanel.mailList`, `.feedList`, `.readingList`),
// clamped to the list's limits and to what leaves the reader its floor, saved when a drag ends.
//
// Cost: while dragging, the width lives in this view's own `@State` and nothing else changes. The list and the reader
// are built once by the tab and held here as values, so a drag step re-evaluates this body only: the list's rows are
// laid out at the new width but not rebuilt, and nothing the model computes (ranking, sections, rows) runs again.
// `PanelWidths` is written once, at the end, and saved. Tests: ListDetailSplitTests.

import SwiftUI

extension ShellTab {
    /// The list beside a reader in this tab, if it has one.
    var splitPanel: ResizablePanel? {
        switch self {
        case .mail: .mailList
        case .social: .feedList
        case .saved: .readingList
        case .agents: .agentList
        case .brief, .reminders: nil
        }
    }
}

/// The pure maths of a list beside a reader. Tested without a view.
public enum SplitLayout {
    /// The reader's floor beside the list.
    public static func readerMin(_ panel: ResizablePanel) -> CGFloat {
        switch panel {
        case .readingList: 360
        case .agentList: AgentsPageLayout.detailMin
        default: MailSplitLayout.readerMin
        }
    }

    /// The narrowest content area that holds the two panes: the list at its minimum, the divider, the reader at its
    /// floor, plus some air. Mail and Feeds fall back to one column below it; the shell lets the side panel give way
    /// for it while the window allows (`ShellModel.contentPreferred`).
    public static func floor(_ panel: ResizablePanel) -> CGFloat {
        switch panel {
        case .mailList, .feedList: MailSplitLayout.splitMin
        case .agentList: AgentsPageLayout.splitFloor
        default: (panel.limits.min + PanelLayout.divider + readerMin(panel) + 39).rounded()
        }
    }

    /// The widest the list may be in a content area `content` wide: its maximum, or what leaves the reader its floor
    /// (never below the list's minimum). Unmeasured (0): its maximum.
    public static func listMax(_ panel: ResizablePanel, content: CGFloat) -> CGFloat {
        let limits = panel.limits
        guard content > 0 else { return limits.max }
        return max(limits.min, min(limits.max, content - PanelLayout.divider - readerMin(panel)))
    }

    /// The list's width as drawn: the stored (or dragged) width within the list's limits and `listMax`.
    public static func listWidth(_ panel: ResizablePanel, stored: CGFloat, content: CGFloat) -> CGFloat {
        min(panel.limits.clamp(stored), listMax(panel, content: content))
    }
}

/// A split's drag in progress: the list's width while the divider is held, nil otherwise. Only `ListDetailSplit`'s
/// own body reads it, so a drag step touches nothing else.
@MainActor @Observable
final class SplitDrag {
    var live: CGFloat?

    /// A drag step: the width within the list's limits and the reader's floor.
    func move(_ panel: ResizablePanel, to width: CGFloat, content: CGFloat) {
        live = SplitLayout.listWidth(panel, stored: width, content: content)
    }

    /// The drag ended: the width goes to `widths` (the divider then saves it) and the drag is over.
    func end(_ panel: ResizablePanel, in widths: PanelWidths) {
        if let w = live { widths.set(panel, w) }
        live = nil
    }
}

/// Non-reactive box holding the latest tab width so `PanelDivider` reads the exact live max-width on drag without
/// forcing SwiftUI to re-evaluate the split view body on every 1pt window resize frame.
final class LiveWidthRef {
    var width: CGFloat
    init(_ width: CGFloat = 1100) { self.width = width }
}

/// List │ reader with a draggable divider between them. `content` is the tab's width (for the clamp).
struct ListDetailSplit<List: View, Detail: View>: View {
    var widths: PanelWidths
    var panel: ResizablePanel
    var content: CGFloat
    var liveContent: LiveWidthRef?
    let list: List
    let detail: Detail
    @State private var drag: SplitDrag

    /// `drag` is for tests, which move the divider without a mouse.
    init(widths: PanelWidths, panel: ResizablePanel, content: CGFloat, liveContent: LiveWidthRef? = nil, drag: SplitDrag? = nil,
         @ViewBuilder list: () -> List, @ViewBuilder detail: () -> Detail) {
        self.widths = widths
        self.panel = panel
        self.content = content
        self.liveContent = liveContent
        self.list = list()
        self.detail = detail()
        _drag = State(initialValue: drag ?? SplitDrag())
    }

    var body: some View {
        let shown = drag.live ?? SplitLayout.listWidth(panel, stored: widths[panel], content: content)
        let liveRef = liveContent
        HStack(spacing: 0) {
            list.frame(width: shown)
            PanelDivider(widths: widths, panel: panel, edge: .leading, current: { shown },
                         resize: { [drag, panel, content, liveRef] in drag.move(panel, to: $0, content: liveRef?.width ?? content) },
                         end: { [drag, widths, panel] in drag.end(panel, in: widths) })
            detail.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
