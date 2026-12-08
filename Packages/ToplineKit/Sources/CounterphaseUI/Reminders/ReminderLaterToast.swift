// The toast after Later on a reminder (8 December 2026): "Moved to Wed 9 Dec, 09:30" with Undo, or, for a repeating
// reminder Counterphase cannot move safely, "Repeating reminders move in Reminders" with Open in Reminders.

import SwiftUI
import CounterphaseCore

struct ReminderLaterToast: View {
    @Environment(\.apPalette) private var p
    var notice: ReminderLaterNotice
    var undo: () -> Void
    var open: () -> Void
    var close: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: notice.kind == .moved ? ActionCommand.later.symbol : "repeat")
                .font(.system(size: 12, weight: .semibold)).foregroundStyle(notice.kind == .moved ? p.today : p.dim)
            VStack(alignment: .leading, spacing: 1) {
                Text(notice.text).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).monospacedDigit()
                Text(notice.item.title).font(.system(size: 11)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: 6)
            switch notice.kind {
            case .moved:
                PillButton("Undo", key: "Z", primary: p.today, compact: true, help: "Puts back the date it had", action: undo)
            case .repeats:
                PillButton("Open in Reminders", icon: .open, compact: true,
                           help: "Move this occurrence in Reminders; Counterphase would move the whole series", action: open)
            }
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
            }
            .buttonStyle(.plain)
            .help("Close")
            .accessibilityLabel("Close")
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: 520)
        .fixedSize(horizontal: false, vertical: true)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(p.today.opacity(0.45), lineWidth: 1))
        .apShadow(p)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Later")
    }
}
