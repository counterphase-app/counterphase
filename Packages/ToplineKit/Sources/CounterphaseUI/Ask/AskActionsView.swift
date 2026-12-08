// The pills under an Ask answer (Ask/AskModelActions.swift): one to three, quiet, with Counterphase's own short titles
// and the explanation on hover. Reply and New email open Mail's composers; Add event and Add reminder open Agenda's
// quick-add card, prefilled, in a popover on the pill. Closing the popover adds nothing.

import SwiftUI
import CounterphaseCore

struct AskActionsRow: View {
    @Environment(\.apPalette) private var p
    var model: AskModel
    /// The pill whose quick-add card is open.
    @State private var adding: String?

    var body: some View {
        if model.proposingActions {
            WorkingDots(tint: p.voice)
                .help("Looking for something to do next")
                .accessibilityLabel(Text("Looking for something to do next"))
        } else if !model.actions.isEmpty {
            // In a row; one under another when the column is too narrow, so no pill wraps or is cut.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { pills }
                VStack(alignment: .leading, spacing: 5) { pills }
            }
        }
    }

    @ViewBuilder private var pills: some View {
        ForEach(model.actions) { action in
            FeedChatChip(title: action.title, symbol: action.symbol,
                         help: action.help(item: model.byID[action.itemID], calendar: model.calendar)) {
                model.perform(action)
                if Self.opensCard(action), model.services.quickAdd?() != nil { adding = action.id }
            }
            .popover(isPresented: Binding(get: { adding == action.id }, set: { if !$0 { closeCard() } }), arrowEdge: .bottom) {
                if let quick = model.services.quickAdd?() {
                    QuickAddBar(model: quick)
                        .padding(14)
                        .frame(width: 460)
                }
            }
        }
    }

    static func opensCard(_ action: AskAction) -> Bool { action.kind == .event || action.kind == .reminder }

    /// The popover closed: a card that was not confirmed adds nothing; an "Added" line goes with it.
    private func closeCard() {
        adding = nil
        guard let quick = model.services.quickAdd?() else { return }
        switch quick.phase {
        case .added: quick.dismissAdded()
        case .confirming: quick.cancel()
        default: break
        }
    }
}
