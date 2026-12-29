// The Reading list and For you, as the Mac last saw them. A small "Offline" mark shows which items carry their text.

import SwiftUI
import CounterphaseSync

public struct ReadingScreen: View {
    @Environment(\.companionPalette) private var p
    @Bindable var model: CompanionModel

    public init(model: CompanionModel) { self.model = model }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ScreenHeader(title: "Reading", line: model.reading == nil ? "" : model.updatedLine, model: model)
            shelves
            let items = model.readingItems
            if items.isEmpty {
                Text(model.mode == .waitingForKey ? "Your reading list appears here once your Mac is connected."
                     : model.shelf == .readingList ? "Nothing saved yet. Read later on your Mac puts things here."
                                                 : "Nothing picked for you yet.")
                    .font(CompanionType.voice).foregroundStyle(p.dim)
                    .companionCard(p)
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(items) { row($0) }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A two-part switch drawn here (not a Picker), so it looks the same in every snapshot.
    private var shelves: some View {
        HStack(spacing: 4) {
            shelfButton(.readingList, "Reading list")
            shelfButton(.forYou, "For you")
        }
        .padding(3)
        .background(p.card2, in: Capsule())
        .overlay(Capsule().stroke(p.line, lineWidth: 0.5))
    }

    private func shelfButton(_ s: CompanionModel.Shelf, _ title: String) -> some View {
        let on = model.shelf == s
        return Button { model.shelf = s } label: {
            Text(title).font(CompanionType.button)
                .foregroundStyle(on ? p.ink : p.dim)
                .frame(maxWidth: .infinity, minHeight: 34)
                .background(on ? p.card : Color.clear, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func row(_ item: ReadingItem) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol(item.kind))
                .font(CompanionType.body)
                .foregroundStyle(p.world)
                .frame(width: 34, height: 34)
                .background(p.world.opacity(0.12), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            VStack(alignment: .leading, spacing: 4) {
                Text(item.title).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(2)
                if !item.gist.isEmpty {
                    Text(item.gist).font(CompanionType.voice).foregroundStyle(p.dim).lineLimit(2)
                }
                HStack(spacing: 6) {
                    Text(meta(item)).font(CompanionType.meta).foregroundStyle(p.faint)
                    if item.text != nil {
                        Text("Offline").font(CompanionType.chip).foregroundStyle(p.today)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(p.today.opacity(0.12), in: Capsule())
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .companionCard(p)
    }

    private func meta(_ item: ReadingItem) -> String {
        [item.source, item.minutes.map { "\($0) min" }].compactMap { $0 }.joined(separator: " · ")
    }

    private func symbol(_ k: ReadingItem.Kind) -> String {
        switch k {
        case .article: "doc.text"
        case .video: "play.rectangle"
        case .mail: "envelope"
        case .post: "bubble.left"
        }
    }
}
