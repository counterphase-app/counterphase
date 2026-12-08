// Two-minute triage: one card at a time, four plain choices, Undo always in reach. Swipe left archives and swipe right
// sets it aside for Later (on iOS); the buttons do the same and say what they do.

import SwiftUI
import CounterphaseSync

public struct TriageScreen: View {
    @Environment(\.companionPalette) private var p
    var model: CompanionModel

    public init(model: CompanionModel) { self.model = model }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Triage").font(CompanionType.title).foregroundStyle(p.ink)
                Text(model.current == nil ? model.updatedLine : model.position + " · " + model.updatedLine)
                    .font(CompanionType.meta).foregroundStyle(p.faint)
            }
            if let card = model.current {
                MailCardView(card: card)
                    #if os(iOS)
                    .gesture(DragGesture(minimumDistance: 40).onEnded { v in
                        if v.translation.width < -80 { model.choose(.archive) }
                        else if v.translation.width > 80 { model.choose(.later) }
                    })
                    #endif
                VStack(spacing: 10) {
                    HStack(spacing: 10) {
                        choice(.archive, p.mail)
                        choice(.later, p.today)
                    }
                    HStack(spacing: 10) {
                        choice(.show, p.voice)
                        choice(.holdBack, p.dim)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text("All clear").font(CompanionType.section).foregroundStyle(p.ink)
                    Text("Nothing left to sort. Your Mac carries out what you chose.")
                        .font(CompanionType.voice).foregroundStyle(p.dim)
                }
                .companionCard(p)
            }
            if model.notice != nil || model.canUndo {
                HStack {
                    Text(model.notice ?? "").font(CompanionType.meta).foregroundStyle(p.dim)
                    Spacer()
                    if model.canUndo {
                        Button("Undo") { model.undo() }
                            .buttonStyle(.plain)
                            .font(CompanionType.button).foregroundStyle(p.voice)
                    }
                }
                .padding(.horizontal, 4)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func choice(_ c: CompanionModel.Choice, _ tint: Color) -> some View {
        Button { model.choose(c) } label: {
            Label(c.title, systemImage: c.symbol)
                .font(CompanionType.button)
                .foregroundStyle(tint)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityHint(hint(c))
    }

    private func hint(_ c: CompanionModel.Choice) -> String {
        switch c {
        case .archive: "Archives this mail on your Mac."
        case .later: "Hides it until this evening."
        case .show: "Mail like this shows from now on."
        case .holdBack: "Mail like this is held back from now on."
        }
    }
}
