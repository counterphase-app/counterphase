// The left menu's order (owner, 3 December 2026): the tabs (Brief, Mail, Upcoming, Agents, Feeds, Reading list) can be
// put in any order, as the side panel's sections can (Side/ExtrasModel.swift). Drag a tab, right-click it, or use the
// arrows in Settings → Appearance → Sidebar. The number keys (1–9, ⌘1–⌘9 in the View menu) follow the order shown.

import SwiftUI
import UniformTypeIdentifiers
import CounterphaseCore

extension ShellTab: Codable {
    /// What a dragged tab carries; the prefix keeps it apart from the side panel's section drags.
    var dragName: String { "sidebar:" + rawValue }
    init?(dragName: String) {
        guard dragName.hasPrefix("sidebar:") else { return nil }
        self.init(rawValue: String(dragName.dropFirst("sidebar:".count)))
    }
}

/// The reader's tab order. Kept in the store (`prefs.sidebar`); tabs missing from it follow in the default order.
public struct SidebarPreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.sidebar"
    public var order: [ShellTab] = []
    public init(order: [ShellTab] = []) { self.order = order }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // A tab from a newer build is dropped rather than failing the record.
        order = ((try? c.decodeIfPresent([String].self, forKey: .order)) ?? []).compactMap(ShellTab.init(rawValue:))
    }

    /// Every tab, in the reader's order.
    public var ordered: [ShellTab] {
        var seen = Set<ShellTab>()
        return (order + ShellTab.allCases).filter { seen.insert($0).inserted }
    }

    /// The standard order, as shipped.
    public var isStandard: Bool { ordered == ShellTab.allCases }

    /// The order after moving `tab` within `visible` (the tabs the menu shows). Tabs not shown (Agents before any agent
    /// is connected) keep their place, so a move never seems to do nothing.
    public func moving(_ tab: ShellTab, _ move: ExtrasModel.Move, visible: [ShellTab]) -> [ShellTab] {
        merged(Reorder.moved(visible, tab, move))
    }

    /// The order after dropping `tab` on `target`'s row, above it or (lower half) below it.
    public func dropping(_ tab: ShellTab, on target: ShellTab, after: Bool, visible: [ShellTab]) -> [ShellTab] {
        guard tab != target else { return ordered }
        var list = visible.filter { $0 != tab }
        guard let i = list.firstIndex(of: target) else { return ordered }
        list.insert(tab, at: after ? i + 1 : i)
        return merged(list)
    }

    /// `visible` in its new order with every other tab back at its old index.
    func merged(_ visible: [ShellTab]) -> [ShellTab] {
        let all = ordered
        var out = visible
        for (i, t) in all.enumerated() where !visible.contains(t) { out.insert(t, at: min(i, out.count)) }
        return out
    }
}

/// Moving one item in a list: top, up, down, bottom. The side panel's sections and the menu's tabs use it.
enum Reorder {
    static func moved<T: Equatable>(_ list: [T], _ item: T, _ move: ExtrasModel.Move) -> [T] {
        guard let i = list.firstIndex(of: item) else { return list }
        var l = list
        l.remove(at: i)
        switch move {
        case .top: l.insert(item, at: 0)
        case .bottom: l.append(item)
        case .up: l.insert(item, at: max(0, i - 1))
        case .down: l.insert(item, at: min(l.count, i + 1))
        }
        return l
    }
}

extension ShellModel {
    /// The number key for a tab: its place in the menu, 1–9. The hint in the menu, the plain key and ⌘ in the View menu.
    public func key(for tab: ShellTab) -> Character? {
        guard let i = tabs.firstIndex(of: tab), i < 9 else { return nil }
        return Character(String(i + 1))
    }

    /// The tab a number key opens, or nil.
    func tabForKey(_ c: Character) -> ShellTab? {
        guard let n = c.wholeNumberValue, n >= 1, n <= min(9, tabs.count) else { return nil }
        return tabs[n - 1]
    }

    public func loadSidebar(_ prefs: SidebarPreferences) {
        if prefs != sidebar { sidebar = prefs }
    }

    public func moveTab(_ tab: ShellTab, _ move: ExtrasModel.Move) {
        setTabOrder(sidebar.moving(tab, move, visible: tabs))
    }

    public func canMoveTab(_ tab: ShellTab, _ move: ExtrasModel.Move) -> Bool {
        Reorder.moved(tabs, tab, move) != tabs
    }

    /// A drag onto another tab's row: above it, or below it when dropped on its lower half.
    public func dropTab(_ tab: ShellTab, on target: ShellTab, after: Bool) {
        setTabOrder(sidebar.dropping(tab, on: target, after: after, visible: tabs))
    }

    public func resetTabOrder() { setTabOrder([]) }

    private func setTabOrder(_ order: [ShellTab]) {
        var p = sidebar
        p.order = order == ShellTab.allCases ? [] : order
        guard p != sidebar else { return }
        sidebar = p
        saveSidebar(p)
    }
}

// MARK: - Dragging a tab

/// Moving a tab in the menu: drag it onto another (a violet line shows where it lands), or right-click for Move to
/// top/up/down/bottom and Reset order. VoiceOver gets the same moves as named actions.
struct SidebarReorder: ViewModifier {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var edge: VerticalEdge?
    @State private var height: CGFloat = 30
    var tab: ShellTab
    var shell: ShellModel

    func body(content: Content) -> some View {
        if staticRendering {
            content
        } else {
            content
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                .overlay(alignment: edge == .bottom ? .bottom : .top) {
                    if edge != nil {
                        Capsule().fill(p.voice).frame(height: 2).offset(y: edge == .bottom ? 1.5 : -1.5)
                            .allowsHitTesting(false)
                    }
                }
                .draggable(tab.dragName) {
                    // The drag image: the tab's name, so it is clear what is being moved.
                    Text(tab.title).font(APType.menu).padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Capsule().fill(p.card))
                }
                .onDrop(of: [.plainText], delegate: SidebarDrop(tab: tab, shell: shell, height: height, edge: $edge))
                .contextMenu {
                    move("Move to top", .top)
                    move("Move up", .up)
                    move("Move down", .down)
                    move("Move to bottom", .bottom)
                    Divider()
                    Button("Reset order") { withAnimation(.snappy(duration: 0.2)) { shell.resetTabOrder() } }
                        .disabled(shell.sidebar.isStandard)
                }
                .accessibilityAction(named: Text("Move up")) { shell.moveTab(tab, .up) }
                .accessibilityAction(named: Text("Move down")) { shell.moveTab(tab, .down) }
        }
    }

    private func move(_ title: String, _ m: ExtrasModel.Move) -> some View {
        Button(title) { withAnimation(.snappy(duration: 0.2)) { shell.moveTab(tab, m) } }
            .disabled(!shell.canMoveTab(tab, m))
    }
}

/// Where a dragged tab would land on this row: above it, or below it on the lower half.
private struct SidebarDrop: DropDelegate {
    var tab: ShellTab
    var shell: ShellModel
    var height: CGFloat
    @Binding var edge: VerticalEdge?

    private func side(_ info: DropInfo) -> VerticalEdge { info.location.y > height / 2 ? .bottom : .top }

    func validateDrop(info: DropInfo) -> Bool { info.hasItemsConforming(to: [.plainText]) }
    func dropEntered(info: DropInfo) { edge = side(info) }
    func dropUpdated(info: DropInfo) -> DropProposal? {
        edge = side(info)
        return DropProposal(operation: .move)
    }
    func dropExited(info: DropInfo) { edge = nil }

    func performDrop(info: DropInfo) -> Bool {
        let after = side(info) == .bottom
        edge = nil
        guard let provider = info.itemProviders(for: [.plainText]).first else { return false }
        let target = tab, shell = shell
        _ = provider.loadObject(ofClass: NSString.self) { object, _ in
            guard let name = object as? NSString, let moved = ShellTab(dragName: name as String) else { return }
            Task { @MainActor in
                withAnimation(.snappy(duration: 0.2)) { shell.dropTab(moved, on: target, after: after) }
            }
        }
        return true
    }
}
