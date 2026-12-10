// The "+" beside Today on the Brief: Agenda's quick add in a popover. (The Brief's widgets that shared this file moved
// to the side panel on 3 December 2026: Side/FocusSections.swift.)

import SwiftUI
import AppKit

// MARK: - Quick add beside Today

/// The "+" beside Today: Upcoming's quick add (the same model and field) in a popover.
struct BriefQuickAddButton: View {
    @Environment(\.apPalette) private var p
    var quickAdd: QuickAddModel
    @State private var open = false

    var body: some View {
        Button { open.toggle() } label: {
            Image(systemName: "plus")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(p.today)
                .frame(width: 26, height: 26)
                .background(Circle().fill(p.today.opacity(open ? 0.2 : 0.1)))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .apHelp("Add a reminder or an event in your own words, as in Agenda: “remind me to call mum on Friday”")
        .accessibilityLabel(Text("Quick add"))
        .popover(isPresented: $open, arrowEdge: .bottom) {
            QuickAddBar(model: quickAdd)
                .padding(14)
                .frame(width: 460)
                .task {
                    try? await Task.sleep(for: .milliseconds(60))     // once the popover's window is key
                    quickAdd.focus()
                }
        }
        .onChange(of: open) { _, isOpen in
            if !isOpen, case .added = quickAdd.phase { quickAdd.dismissAdded() }
        }
        .onChange(of: quickAdd.phase) { _, phase in
            switch phase {
            case .idle, .added: break
            default: if !open { open = true }
            }
        }
        .onChange(of: quickAdd.focusRequest) { _, _ in
            if !open { open = true }
        }
        .onAppear {
            switch quickAdd.phase {
            case .idle, .added: break
            default: if !open { open = true }
            }
        }
    }
}
