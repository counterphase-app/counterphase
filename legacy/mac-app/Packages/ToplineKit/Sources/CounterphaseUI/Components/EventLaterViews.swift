// Later on an event, the two small capsules over the status bar: the toast after a move ("Moved to tomorrow 11:45" with
// Undo) and the question before moving an event with guests ("Move it and send the update to 3 people?").

import SwiftUI
import CounterphaseCore

struct EventLaterToast: View {
    @Environment(\.apPalette) private var p
    var notice: EventLaterNotice
    var undo: () -> Void
    var close: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: ActionCommand.later.symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.today)
            VStack(alignment: .leading, spacing: 1) {
                Text(notice.text).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).monospacedDigit()
                Text(notice.title).font(.system(size: 11)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: 6)
            PillButton("Undo", key: "Z", primary: p.today, compact: true, help: "Puts it back at its old time in Calendar", action: undo)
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

struct EventMoveConfirm: View {
    @Environment(\.apPalette) private var p
    var line: String
    var title: String
    var move: () -> Void
    var cancel: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "person.2").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.today)
            VStack(alignment: .leading, spacing: 1) {
                Text(line).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                Text(title).font(.system(size: 11)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: 6)
            PillButton("Move", key: "↵", primary: p.today, compact: true, help: "Calendar sends them the new time", action: move)
            PillButton("Cancel", compact: true, help: "Leave it where it is (Esc)", action: cancel)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: 560)
        .fixedSize(horizontal: false, vertical: true)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(p.today.opacity(0.45), lineWidth: 1))
        .apShadow(p)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(line)
    }
}
