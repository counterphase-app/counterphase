// The Brief's held-back line (Mail/HeldCue.swift): one quiet text line, not a card. "● Also held back · 7 since this
// morning · mostly newsletters · 1 from a person". It closes To process, or follows the all-clear line when nothing
// needs you, and is never shown at 0. A click opens Mail at Held back; opening the Brief never counts as having looked.

import SwiftUI
import CounterphaseCore

struct BriefHeldLine: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var model: BriefModel
    var now: Date
    /// The space above, only when the line shows.
    var top: CGFloat
    /// Under the all-clear line, which is centred.
    var centred = false

    var body: some View {
        if let held = model.heldCue, held.cue.shows {
            line(held.cue, since: HeldCue.since(held.seenAt, now: now, calendar: model.calendar))
                .modifier(BriefHeldDropTarget(model: model))
                .padding(.top, top)
                .transition(.opacity)
        }
    }

    private func line(_ cue: HeldCue, since: String) -> some View {
        Button { model.navigate(.heldBack) } label: {
            HStack(spacing: 8) {
                Circle().fill(p.voice).frame(width: 6, height: 6)
                // Narrow: the kinds go first; the person clause always stays.
                ViewThatFits(in: .horizontal) {
                    words(cue, since: since, kinds: true).fixedSize()
                    words(cue, since: since, kinds: false).fixedSize()
                    words(cue, since: since, kinds: false).truncationMode(.tail)
                }
                if !centred { Spacer(minLength: 0) }
                Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.faint)
                    .opacity(hover ? 1 : 0)
            }
            .padding(.horizontal, 16).padding(.vertical, 4)
            .frame(maxWidth: centred ? .infinity : nil, alignment: centred ? .center : .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(cue.help)
        .accessibilityLabel(Text(cue.accessibilityLabel))
        .accessibilityHint(Text(cue.help))
    }

    private func words(_ cue: HeldCue, since: String, kinds: Bool) -> some View {
        var t = Text(cue.briefLead(since: since)).foregroundStyle(p.faint)
        if kinds, let tail = cue.kindsTail { t = t + Text(" · " + tail).foregroundStyle(p.faint) }
        if let people = cue.peopleTail { t = t + Text(" · " + people).foregroundStyle(p.dim) }
        return t.font(APType.peek).lineLimit(1)
    }
}
