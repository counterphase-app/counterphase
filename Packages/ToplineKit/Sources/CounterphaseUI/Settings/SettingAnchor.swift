// Settings search's jump: `SettingsModel.jump(to:)` switches pane, opens a Feeds & Podcasts section or a closed group,
// then sets `focus`; the Settings view scrolls to the row's `.settingAnchor(id)` and the row tints once, calmly
// (in over 120 ms, held 1.4 s, out over 500 ms; no fade with Reduce Motion).

import SwiftUI

public struct SettingsFocus: Equatable, Sendable {
    public let id: String
    public let token: UUID
    public init(id: String, token: UUID = UUID()) { self.id = id; self.token = token }
}

extension SettingsModel {
    /// Opens the setting `id` names: its pane, then its section or closed group, then focuses the row. Unknown ids
    /// do nothing and return false.
    @discardableResult
    public func jump(to id: String) -> Bool {
        guard let entry = SettingsIndex.entry(id) else { return false }
        pane = entry.pane
        if entry.pane == .social, outThere.section != entry.section { openSection(entry.section) }
        if let group = entry.reveal { revealed.insert(group) }
        focus = SettingsFocus(id: id)
        return true
    }

    /// A closed group's open state, so a jump can open it.
    func revealBinding(_ group: String) -> Binding<Bool> {
        Binding(get: { self.revealed.contains(group) },
                set: { open in if open { self.revealed.insert(group) } else { self.revealed.remove(group) } })
    }
}

extension EnvironmentValues {
    /// The row Settings search jumped to, and the pane's tint for its highlight.
    @Entry var settingsFocus: SettingsFocus? = nil
    @Entry var settingsFocusTint: Color = .accentColor
}

extension View {
    /// Marks a Settings row (or heading) as `id` in SettingsIndex: the scroll anchor, and a brief tint when a search
    /// jumps to it. Every id in the index must be drawn with this (SettingsSearchTests).
    func settingAnchor(_ id: String) -> some View { modifier(SettingAnchorModifier(id: id)) }
}

struct SettingAnchorModifier: ViewModifier {
    let id: String
    @Environment(\.settingsFocus) private var focus
    @Environment(\.settingsFocusTint) private var tint
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var lit = false
    @AccessibilityFocusState private var voiceOver: Bool

    func body(content: Content) -> some View {
        content
            .overlay {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(tint.opacity(lit ? 0.10 : 0))
                    .padding(-4)
                    .allowsHitTesting(false)
            }
            .accessibilityFocused($voiceOver)
            .id(id)
            .task(id: focus?.token) {
                guard let focus, focus.id == id else { return }
                voiceOver = true
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.12)) { lit = true }
                try? await Task.sleep(for: .milliseconds(1520))
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.5)) { lit = false }
            }
    }
}
