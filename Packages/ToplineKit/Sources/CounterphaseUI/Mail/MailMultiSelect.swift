// Mail multi-select & bulk triage (⌘-click to toggle, ⇧-click for range, floating bottom action bar).

import SwiftUI
import CounterphaseCore

extension MailViewModel {
    /// Handles a row click with optional Command (toggle) or Shift (range) modifiers.
    public func handleRowClick(_ row: MailRow, command: Bool, shift: Bool) {
        guard let item = row.item else {
            clearMultiSelection()
            activate(row.id)
            return
        }
        if command {
            if multiSelectedIDs.isEmpty, let curID = selectedRow?.item?.id, curID != item.id {
                multiSelectedIDs.insert(curID)
            }
            if multiSelectedIDs.contains(item.id) {
                multiSelectedIDs.remove(item.id)
            } else {
                multiSelectedIDs.insert(item.id)
            }
            return
        }
        if shift, let anchorRowID = selectedID,
           let a = rows.firstIndex(where: { $0.id == anchorRowID }),
           let b = rows.firstIndex(where: { $0.id == row.id }) {
            let lo = min(a, b), hi = max(a, b)
            let rangeIDs = rows[lo...hi].compactMap { $0.item?.id }
            multiSelectedIDs.formUnion(rangeIDs)
            return
        }
        clearMultiSelection()
        activate(row.id)
    }

    public func clearMultiSelection() {
        if !multiSelectedIDs.isEmpty { multiSelectedIDs.removeAll() }
    }

    /// Runs a triage action across all multi-selected mail items and clears the selection.
    public func bulkPerform(_ action: MailAction) {
        let ids = multiSelectedIDs
        guard !ids.isEmpty else { return }
        let targets = items.filter { ids.contains($0.id) }
        multiSelectedIDs.removeAll()
        for item in targets {
            perform(action, on: item)
        }
        let n = targets.count
        switch action {
        case .archive: status = "Archived \(n) \(n == 1 ? "message" : "messages")"
        case .delete: status = "Moved \(n) \(n == 1 ? "message" : "messages") to Trash"
        case .markRead: status = "Marked \(n) \(n == 1 ? "message" : "messages") read"
        case .markUnread: status = "Marked \(n) \(n == 1 ? "message" : "messages") unread"
        default: break
        }
    }
}

/// Floating bottom bar shown only when 2+ mail items are multi-selected via ⌘-click or ⇧-click.
struct MailBulkSelectionBar: View {
    @Environment(\.apPalette) private var p
    var model: MailViewModel

    var body: some View {
        let count = model.multiSelectedIDs.count
        if count >= 2 {
            HStack(spacing: 8) {
                Text("\(count) selected")
                    .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit()
                Rectangle().fill(p.line).frame(width: 1, height: 16)
                PillButton("Archive", symbol: "archivebox", compact: true) { model.bulkPerform(.archive) }
                PillButton("Trash", symbol: "trash", compact: true) { model.bulkPerform(.delete) }
                PillButton("Mark read", symbol: "envelope.open", compact: true) { model.bulkPerform(.markRead) }
                Button { model.clearMultiSelection() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .semibold)).foregroundStyle(p.dim)
                        .frame(width: 22, height: 22)
                        .background(Circle().fill(p.card2))
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Clear selection")
                .accessibilityLabel("Clear selection")
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(p.mail.opacity(0.35), lineWidth: 1))
            .apShadow(p)
            .padding(.bottom, 14)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }
}
