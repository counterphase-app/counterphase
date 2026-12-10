// Mail in two panes (owner, 3 December 2026: "a single-column view on a desktop app is weird, especially when it
// suddenly changes when I select a mail"). The list sits on the left at a width the user drags (default 420 pt,
// saved, double-click resets), the reader on the right. Selection changes only the reader's content: the list never
// changes width or layout because of it. The two panes are the shared `ListDetailSplit` (Shell/ListDetailSplit.swift).
// Opening the tab selects the first mail, so the reader is never empty; with
// nothing left it shows "All caught up". Below `MailSplitLayout.splitMin` the tab falls back to one column that
// pushes the reader full width (Esc or Back returns). That is the only layout change, and the tab's width drives it,
// with a margin either side (860 pt down, 900 pt up) and the same views kept across it.

import SwiftUI
import CounterphaseCore

/// How the Mail tab is laid out.
public enum MailLayout: String, Sendable {
    /// The list and the reader side by side.
    case split
    /// One column: the list, or the reader pushed over it (narrow windows).
    case single
}

/// The pure maths of the two panes. Tested without a view.
public enum MailSplitLayout {
    /// The narrowest content area that holds two panes (the list at its minimum, the divider, the reader at its
    /// minimum, plus some air). Narrower: one column.
    public static let splitMin: CGFloat = 880
    /// The reader's floor beside the list.
    public static let readerMin: CGFloat = 500

    /// Two panes or one, from the content area's width alone. Unmeasured (0) counts as wide: the desktop default.
    public static func mode(width: CGFloat) -> MailLayout {
        width <= 0 || width >= splitMin ? .split : .single
    }

    /// Hysteresis around `splitMin` (final review P4): two panes fold to one below `splitDown`, one column opens to
    /// two at `splitUp`. Dragging a window or a panel edge back and forth across 880 pt no longer flips the layout.
    public static let splitDown: CGFloat = 860
    public static let splitUp: CGFloat = 900

    /// The layout at `width`, given the one shown now.
    public static func mode(width: CGFloat, current: MailLayout) -> MailLayout {
        guard width > 0 else { return .split }
        switch current {
        case .split: return width < splitDown ? .single : .split
        case .single: return width >= splitUp ? .split : .single
        }
    }

    /// The widest the list may be in a content area `content` wide: its maximum, or what leaves the reader its floor.
    public static func listMax(content: CGFloat) -> CGFloat { SplitLayout.listMax(.mailList, content: content) }

    /// The list's width as drawn: the stored width, clamped to its limits and to what leaves the reader its floor.
    public static func listWidth(stored: CGFloat, content: CGFloat) -> CGFloat {
        SplitLayout.listWidth(.mailList, stored: stored, content: content)
    }
}

/// What the "All caught up" panel lists: the lines still folded in the list (Still to do, Earlier and the like) and
/// the Held back groups, with their counts.
public struct MailCaughtUp: Equatable, Sendable {
    public var waiting: [MailGroup]
    public var held: [MailGroup]
    public var heldCount: Int { held.reduce(0) { $0 + $1.items.count } }
    public var todoCount: Int { waiting.first { $0.cat == "todo" }?.items.count ?? 0 }

    public static func of(_ rows: [MailRow]) -> MailCaughtUp {
        var waiting: [MailGroup] = [], held: [MailGroup] = []
        var inHeld = false
        for row in rows {
            if case .head(let section, _) = row.kind { inHeld = section == .held; continue }
            guard let g = row.group, !g.items.isEmpty else { continue }
            if inHeld { held.append(g) } else { waiting.append(g) }
        }
        return MailCaughtUp(waiting: waiting, held: held)
    }

    /// The line under the title.
    public var subtitle: String {
        switch todoCount {
        case 0: "Nothing new needs you."
        case 1: "Nothing new. One mail still to do."
        default: "Nothing new. \(todoCount) mails still to do."
        }
    }

    /// "12 held back: newsletters, notifications and receipts."
    public var heldLine: String? {
        guard heldCount > 0 else { return nil }
        let names = held.map { $0.label.lowercased() }
        let list = names.count <= 1 ? names.joined() : names.dropLast().joined(separator: ", ") + " and " + names.last!
        return "\(heldCount) held back: \(list)."
    }
}

// MARK: - Model

extension MailViewModel {
    /// The tab's width decided the layout (never selection). Entering two panes fills the reader at once.
    public func setLayout(_ new: MailLayout) {
        guard new != layout else { return }
        layout = new
        keepReaderFilled()
    }

    /// Two panes: the reader shows the selected mail; when the selection is not a mail (a group line, or the tab just
    /// opened on "Still to do") the first mail in the list is selected and shown. Nothing open and no mail in the list:
    /// the reader shows "All caught up". Does nothing in one column, where the list is the home.
    public func keepReaderFilled() {
        guard layout == .split, openID == nil else { return }
        if let item = selectedRow?.item { open(item); return }
        guard let first = rows.first(where: { $0.item != nil && $0.isSelectable }) else { return }
        select(first.id)
    }

    /// A row Space may open in place. Beside the reader the "Matters now" cards are compact rows too, so they peek.
    func canPeek(_ row: MailRow) -> Bool {
        if row.isPeekable { return true }
        if layout == .split, case .card = row.kind { return true }
        return false
    }

    /// "All caught up": opens a folded line and shows its first mail.
    public func openGroup(_ cat: String) {
        toggleGroup(cat, open: true)
        if let first = rows.first(where: { $0.id.hasPrefix("i:\(cat):") }) { select(first.id) }
        else if let line = rows.first(where: { $0.group?.cat == cat }) { select(line.id) }
    }

    /// "Open Held back": the first Held back group, opened, with its first mail in the reader.
    public func openHeldBack() {
        guard let first = MailCaughtUp.of(rows).held.first else { return }
        openGroup(first.cat)
    }
}

// MARK: - Views

/// The Mail tab's panes at a given width. Two panes: list │ reader. One column: the list, or the reader over it.
/// One view hierarchy for both (final review P4): crossing the threshold changes the list's frame, the divider and the
/// Back line, never the identity of the list or the reader, so the open message's web view is not made again.
struct MailSplitView: View {
    @Environment(\.apPalette) private var p
    var model: MailViewModel
    var widths: PanelWidths
    var layout: MailLayout
    /// The clamped list width for the current window size; constant while the window has room, so live resizes do not
    /// re-evaluate the list or reader body.
    var listWidth: CGFloat
    /// Non-reactive live tab width read only while dragging the divider.
    var liveWidth: LiveWidthRef

    var body: some View {
        let split = layout == .split
        let reading = model.isReading
        let list = listWidth
        // One column with a mail open: the reader covers the list, which stays underneath (hidden) so Back returns
        // to the same scroll position.
        let covered = !split && reading
        ZStack(alignment: .topLeading) {
            MailListPane(model: model, layout: layout)
                .frame(width: split ? list : nil)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .opacity(covered ? 0 : 1)
                .allowsHitTesting(!covered)
                .accessibilityHidden(covered)
            if split {
                PanelDivider(widths: widths, panel: .mailList, edge: .leading, current: { list }) { [widths, liveWidth] in
                    widths.set(.mailList, $0, max: MailSplitLayout.listMax(content: liveWidth.width))
                }
                .padding(.leading, list)
            }
            if split || reading {
                VStack(spacing: 0) {
                    if !split {
                        ReaderBackBar { model.closeReader() }
                        Rectangle().fill(p.line).frame(height: 1)
                    }
                    MailReaderPane(model: model)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .background(p.background)
                .padding(.leading, split ? list + PanelLayout.divider : 0)
            }
        }
    }
}

/// The reader's pane: the open mail, or "All caught up". Its own view, so a new mail redraws this and not the list.
struct MailReaderPane: View {
    @Environment(\.appearsActive) private var appearsActive
    var model: MailViewModel

    var body: some View {
        Group {
            if let item = model.openItem {
                MailReaderView(item: item, model: model)
                    .environment(\.mailReaderShowsClose, false)
            } else {
                CaughtUpPanel(model: model)
            }
        }
        // A newsletter's reading time runs only while the reader is on screen in the key window (4 December 2026).
        .onAppear { model.setReaderActive(appearsActive) }
        .onDisappear { model.setReaderActive(false) }
        .onChange(of: appearsActive) { _, on in model.setReaderActive(on) }
    }
}

/// "‹ Mail" above the pushed reader in one column.
struct ReaderBackBar: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: () -> Void

    var body: some View {
        HStack {
            Button(action: action) {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.left").font(.system(size: 11, weight: .semibold))
                    Text("Mail").font(.system(size: 13, weight: .medium))
                }
                .foregroundStyle(hover ? p.ink : p.dim)
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(Capsule().fill(hover ? p.card2 : .clear))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .onHover { hover = $0 }
            .help("Back to the list (Esc)")
            .accessibilityLabel(Text("Back to the list"))
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
    }
}

/// Nothing left to read: a calm panel with what waits folded in the list and what is held back, and a way in.
struct CaughtUpPanel: View {
    @Environment(\.apPalette) private var p
    var model: MailViewModel

    var body: some View {
        let summary = MailCaughtUp.of(model.rows)
        VStack(spacing: 14) {
            ZStack {
                Circle().fill(p.voiceBackground).frame(width: 56, height: 56)
                Image(systemName: "checkmark").font(.system(size: 22, weight: .semibold)).foregroundStyle(p.voice)
            }
            VStack(spacing: 4) {
                Text("All caught up").font(APType.sectionTitle).foregroundStyle(p.ink)
                Text(summary.subtitle).font(APType.sectionSub).foregroundStyle(p.dim)
            }
            if let line = summary.heldLine {
                Text(line).font(APType.meta).foregroundStyle(p.faint).multilineTextAlignment(.center)
            }
            let lines = summary.waiting + summary.held
            if !lines.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(lines.enumerated()), id: \.element.cat) { n, g in
                        if n > 0 { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 14) }
                        CaughtUpLine(group: g) { model.openGroup(g.cat) }
                    }
                }
                .background(RoundedRectangle(cornerRadius: APRadius.group).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: APRadius.group).strokeBorder(p.line))
                .frame(maxWidth: 340)
            }
            if !summary.held.isEmpty {
                PrimaryButton(title: "Open Held back", tint: p.voice) { model.openHeldBack() }
                    .help("Opens the first Held back group and shows its first mail")
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(p.background)
        .accessibilityElement(children: .contain)
    }
}

/// One folded line in "All caught up": its name and count; a click opens it in the list.
private struct CaughtUpLine: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var group: MailGroup
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Text(group.label).font(APType.row).foregroundStyle(p.ink).lineLimit(1)
                Spacer(minLength: 8)
                Text("\(group.items.count)").font(APType.time).foregroundStyle(p.faint).monospacedDigit()
                Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
            }
            .padding(.horizontal, 14).frame(height: 36)
            .background(hover ? p.card2 : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help("Open \(group.label) in the list")
    }
}

// MARK: - Reader chrome

private struct ReaderShowsCloseKey: EnvironmentKey { static let defaultValue = true }

extension EnvironmentValues {
    /// The reader's ✕. Off in two panes (the reader is always there) and in one column (a Back line replaces it).
    var mailReaderShowsClose: Bool {
        get { self[ReaderShowsCloseKey.self] }
        set { self[ReaderShowsCloseKey.self] = newValue }
    }
}
