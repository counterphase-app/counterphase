// "Sending… Undo": the toast that follows a send across tabs and a closed reader. While it counts down nothing has left
// this Mac; Undo (or Z) puts the reply back exactly as it was. Afterwards it says how it went, then goes.

import SwiftUI
import CounterphaseCore

struct SendToast: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var pending: PendingSend
    var undo: () -> Void
    var undoArchive: () -> Void = {}
    var close: () -> Void
    var show: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            icon
            text.font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
            Spacer(minLength: 6)
            switch pending.phase {
            case .waiting:
                PillButton("Undo", key: "Z", primary: p.mail, compact: true,
                           help: pending.archiveAfter ? "Stops the send and keeps the thread in your inbox"
                                                      : "Stops the send; the reply comes back to edit",
                           action: undo)
            case .sending:
                EmptyView()
            case .uncertain:
                PillButton("Show", compact: true, help: "Opens the reply, where you can check Sent", action: show)
                closeButton
            case .failed:
                PillButton("Show", compact: true, help: "Opens the reply to try again or save it to Drafts", action: show)
                closeButton
            case .sent:
                if pending.canUndoArchive {
                    PillButton("Undo", key: "Z", compact: true,
                               help: "Moves the archived thread back to your inbox; your reply stays sent",
                               action: undoArchive)
                }
                closeButton
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: 460)
        .fixedSize(horizontal: false, vertical: true)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(tone.opacity(0.45), lineWidth: 1))
        .apShadow(p)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Send status")
    }

    private var tone: Color {
        switch pending.phase {
        case .waiting, .sending: p.mail
        case .sent: pending.archiveError != nil ? p.overdue : p.today
        case .failed, .uncertain: p.overdue
        }
    }

    @ViewBuilder private var icon: some View {
        switch pending.phase {
        case .waiting: Image(systemName: "paperplane").foregroundStyle(p.mail)
        case .sending: WorkingDots(tint: p.mail)
        case .sent:
            Image(systemName: pending.archiveError != nil ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(pending.archiveError != nil ? p.overdue : p.today)
        case .failed, .uncertain: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(p.overdue)
        }
    }

    @ViewBuilder private var text: some View {
        switch pending.phase {
        case .waiting:
            if staticRendering {
                Text(pending.archiveAfter ? "Sending & archiving…" : "Sending…")
            } else {
                TimelineView(.periodic(from: .now, by: 1)) { ctx in
                    let left = max(0, Int(pending.until.timeIntervalSince(ctx.date).rounded(.up)))
                    Text(pending.archiveAfter ? "Sending & archiving in \(left) s…" : "Sending in \(left) s…").monospacedDigit()
                }
            }
        case .sending: Text("Sending…")
        case .sent:
            if pending.archived { Text("Sent & archived") }
            else if let err = pending.archiveError { Text("Sent · \(err)") }
            else { Text("Sent") }
        case .failed(let why): Text(why)
        case .uncertain: Text("It may have gone; check Sent before sending again")
        }
    }

    private var closeButton: some View {
        Button(action: close) {
            Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
        }
        .buttonStyle(.plain)
        .help("Close")
        .accessibilityLabel("Close")
    }
}
