// The views for Held back's Archive all and Hide (HeldBulk.swift): the group row's `…` menu and context menu, the
// confirmation anchored to the row, and the toast with progress and Undo.

import SwiftUI
import CounterphaseCore

/// What a Held back group row can do; nil on every other group line.
struct GroupBulkActions {
    var archiveAll: () -> Void
    var hide: () -> Void
    /// The confirmation shows on this row.
    var confirming: HeldBulkRequest?
    var confirm: () -> Void
    var cancel: () -> Void

    @MainActor static func make(_ g: MailGroup, model: MailViewModel) -> GroupBulkActions? {
        guard HeldBulk.eligible(g.cat) else { return nil }
        return GroupBulkActions(archiveAll: { model.beginArchiveAll(g.cat) }, hide: { model.hideGroup(g.cat) },
                                confirming: model.bulkConfirm?.cat == g.cat ? model.bulkConfirm : nil,
                                confirm: { model.confirmArchiveAll() }, cancel: { model.cancelArchiveAll() })
    }

    /// The shared overflow pills: the `…` menu lists them with their keys.
    var pills: [PillSpec] {
        [PillSpec("Archive all…", symbol: "archivebox", key: "E", help: HeldBulk.archiveHelp, action: archiveAll),
         PillSpec("Hide in Counterphase", symbol: "eye.slash", key: "H", help: HeldBulk.hideHelp, action: hide)]
    }
}

/// The context menu, the confirmation popover and the accessibility actions of a Held back group row.
struct GroupBulkAttachments: ViewModifier {
    var bulk: GroupBulkActions?

    func body(content: Content) -> some View {
        if let bulk {
            content
                .contextMenu { GroupBulkMenuItems(actions: bulk) }
                .popover(isPresented: Binding(get: { bulk.confirming != nil }, set: { if !$0 { bulk.cancel() } }), arrowEdge: .bottom) {
                    if let request = bulk.confirming {
                        ArchiveAllConfirmation(request: request, confirm: bulk.confirm, cancel: bulk.cancel)
                    }
                }
                .accessibilityAction(named: Text("Archive all"), bulk.archiveAll)
                .accessibilityAction(named: Text("Hide in Counterphase"), bulk.hide)
        } else {
            content
        }
    }
}

/// The right-click menu of a Held back group row: the same two actions.
struct GroupBulkMenuItems: View {
    var actions: GroupBulkActions
    var body: some View {
        Button("Archive all… (E)", action: actions.archiveAll).help(HeldBulk.archiveHelp)
        Button("Hide in Counterphase (H)", action: actions.hide).help(HeldBulk.hideHelp)
    }
}

/// "Archive 12 newsletters in your mailbox?" with Archive and Cancel, anchored to the row.
struct ArchiveAllConfirmation: View {
    @Environment(\.apPalette) private var p
    var request: HeldBulkRequest
    var confirm: () -> Void
    var cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(request.question).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(HeldBulk.confirmDetail).font(.system(size: 12)).foregroundStyle(p.dim)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
                Button("Archive", action: confirm).keyboardShortcut(.defaultAction)
            }
            .controlSize(.small)
        }
        .padding(14)
        .frame(width: 300)
        .onKeyPress(characters: CharacterSet(charactersIn: "eE")) { _ in
            confirm()
            return .handled
        }
    }
}

/// Progress, the result and Undo for a batch, in the send toast's style.
struct HeldBulkToast: View {
    @Environment(\.apPalette) private var p
    var notice: HeldBulkNotice
    var undo: () -> Void
    var close: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            icon
            Text(notice.text).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).monospacedDigit()
            Spacer(minLength: 6)
            if notice.canUndo {
                PillButton("Undo", key: "Z", primary: p.mail, compact: true, help: "Brings back exactly these mails", action: undo)
            }
            if notice.tone != .working {
                Button(action: close) {
                    Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
                }
                .buttonStyle(.plain)
                .help("Close")
                .accessibilityLabel("Close")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .frame(maxWidth: 520)
        .fixedSize(horizontal: false, vertical: true)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(tone.opacity(0.45), lineWidth: 1))
        .apShadow(p)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Held back status")
    }

    private var tone: Color {
        switch notice.tone {
        case .working: p.mail
        case .done: p.today
        case .failed: p.overdue
        }
    }

    @ViewBuilder private var icon: some View {
        switch notice.tone {
        case .working: WorkingDots(tint: p.mail)
        case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(p.today)
        case .failed: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(p.overdue)
        }
    }
}
