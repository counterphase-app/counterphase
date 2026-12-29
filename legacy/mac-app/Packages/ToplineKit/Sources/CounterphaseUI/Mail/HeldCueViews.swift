// The held-back cue's views (Mail/HeldCue.swift has the count and the words). Quieter than everything else on the page:
// a 6 pt dot in Held back's own tint and faint text, no fill, no bold, no motion beyond a fade when the count changes.

import SwiftUI
import CounterphaseCore

/// Mail's title row: "● 7 held back" (beside the reader just "● 7"). Hover says what they are; a click shows them.
struct HeldCueButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hover = false
    var cue: HeldCue
    /// Beside the reader: the dot and the count only.
    var compact = false
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Circle().fill(p.voice).frame(width: 6, height: 6)
                Text(compact ? cue.countText : cue.label ?? "")
                    .font(APType.meta)
                    .foregroundStyle(hover ? p.dim : p.faint)
                    .contentTransition(.opacity)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: cue.count)
            }
            .lineLimit(1)
            .fixedSize()
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(cue.help)
        .accessibilityLabel(Text(cue.accessibilityLabel))
        .accessibilityHint(Text(cue.help))
    }
}
