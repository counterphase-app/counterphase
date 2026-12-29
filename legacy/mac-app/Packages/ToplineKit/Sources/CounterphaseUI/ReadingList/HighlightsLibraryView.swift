// The Highlights list (ReadingList/HighlightsLibrary.swift): a header like the Reading list's, a search field and
// By source / By date, then the groups with one row per item. Rows are lazy in the window and eager in snapshots.

import SwiftUI
import CounterphaseCore

extension HighlightKind {
    /// The Reading list's hue for the same kind of item.
    var hue: ChipHue {
        switch self {
        case .newsletter: .teal
        case .mail: .amber
        case .feedArticle: .violet
        case .post: .blue
        case .video: .coral
        case .podcast: .green
        }
    }

    var symbol: String {
        switch self {
        case .newsletter: "newspaper"
        case .mail: "envelope"
        case .feedArticle: "doc.text"
        case .post: "text.bubble"
        case .video: "play.rectangle"
        case .podcast: "headphones"
        }
    }
}

enum HighlightsCopy {
    static let title = "Highlights"
    static let symbol = "highlighter"
    static func tint(_ p: APPalette) -> Color { ChipHue.amber.color(p) }
}

struct HighlightsLibraryView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: HighlightsLibraryModel
    var back: () -> Void
    @FocusState private var searchFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.padding(EdgeInsets(top: 34, leading: 18, bottom: 10, trailing: 14))     // clear of the window buttons
            controls.padding(.horizontal, 18).padding(.bottom, 10)
            Rectangle().fill(p.line).frame(height: 1)
            let groups = model.groups
            if groups.isEmpty {
                empty
            } else if staticRendering {
                Color.clear.overlay(alignment: .top) { list(groups).fixedSize(horizontal: false, vertical: true) }.clipped()
            } else {
                ScrollView { list(groups) }
            }
        }
        .background(p.background)
        .onAppear { model.appear() }
    }

    private var header: some View {
        let tint = HighlightsCopy.tint(p)
        return HStack(spacing: 10) {
            Image(systemName: HighlightsCopy.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 26, height: 26)
                .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(tint.opacity(p.isDark ? 0.22 : 0.14)))
            VStack(alignment: .leading, spacing: 1) {
                Text(HighlightsCopy.title).font(APType.sectionTitle).foregroundStyle(p.ink)
                Text(model.subtitle).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
            }
            .help("Everything you highlighted in focus reading (H), across newsletters, feeds and mail. Each item's note is in Documents/Counterphase/Highlights, in a folder per source")
            Spacer(minLength: 6)
            Button(action: back) {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.left").font(.system(size: 10, weight: .semibold))
                    Text(ReadingListCopy.title).font(.system(size: 12, weight: .medium)).lineLimit(1)
                }
                .foregroundStyle(p.dim)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Capsule().fill(p.card2)).overlay(Capsule().strokeBorder(p.line))
            }
            .buttonStyle(.plain).fixedSize().apHelp("Back to the items you saved (Esc)")
        }
    }

    private var controls: some View {
        HStack(spacing: 8) {
            searchField.frame(maxWidth: 340)
            ForEach(HighlightsGrouping.allCases, id: \.self) { g in
                let on = model.grouping == g
                Button { model.grouping = g } label: {
                    Text(g.title).font(.system(size: 12.5, weight: on ? .semibold : .regular)).lineLimit(1)
                        .foregroundStyle(on ? p.ink : p.dim)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(Capsule().fill(on ? HighlightsCopy.tint(p).opacity(p.isDark ? 0.24 : 0.16) : p.card2))
                        .overlay(Capsule().strokeBorder(on ? HighlightsCopy.tint(p).opacity(0.45) : p.line))
                }
                .buttonStyle(.plain).fixedSize()
                .apHelp(g.help)
            }
            Spacer(minLength: 0)
        }
    }

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").font(.system(size: 12)).foregroundStyle(p.faint)
            if staticRendering {
                Text(model.query.isEmpty ? "Search highlights" : model.query)
                    .font(.system(size: 13)).foregroundStyle(model.query.isEmpty ? p.faint : p.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                TextField("Search highlights", text: $model.query)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13))
                    .focused($searchFocused)
                    .onSubmit { if let first = model.groups.first?.entries.first { model.open(first.key) } }
                    .onKeyPress(.escape) { model.query = ""; searchFocused = false; return .handled }
            }
            if model.isSearching {
                Button { model.query = ""; searchFocused = false } label: {
                    Image(systemName: "xmark.circle.fill").font(.system(size: 12)).foregroundStyle(p.faint)
                }
                .buttonStyle(.plain)
                .apHelp("Clear the search (Esc)")
            }
        }
        .padding(.horizontal, 9).padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card2))
        .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(searchFocused ? HighlightsCopy.tint(p).opacity(0.6) : p.line))
        .apHelp("Finds words in the highlighted passages, titles and sources")
    }

    private func list(_ groups: [HighlightGroup]) -> some View {
        MaybeLazyVStack(lazy: !staticRendering, spacing: 2) {
            ForEach(groups) { group in
                HighlightGroupHeader(group: group)
                    .padding(.top, 14).padding(.bottom, 3).padding(.horizontal, 14)
                ForEach(group.entries) { entry in
                    HighlightRow(entry: entry, bySource: model.grouping == .source, selected: model.selectedKey == entry.key,
                                 now: model.now(), calendar: model.calendar,
                                 showInFinder: { model.showInFinder(entry.key) })
                        .contentShape(Rectangle())
                        .onTapGesture { model.open(entry.key) }
                        .contextMenu {
                            Button("Read in Focus") { model.open(entry.key) }
                            Button("Show in Finder") { model.showInFinder(entry.key) }.disabled(entry.file == nil)
                        }
                        .padding(.horizontal, 8)
                }
            }
        }
        .frame(maxWidth: 860, alignment: .leading)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var empty: some View {
        VStack(spacing: 12) {
            ZStack {
                Circle().fill(HighlightsCopy.tint(p).opacity(0.14)).frame(width: 56, height: 56)
                Image(systemName: model.isSearching ? "magnifyingglass" : HighlightsCopy.symbol)
                    .font(.system(size: 22, weight: .semibold)).foregroundStyle(HighlightsCopy.tint(p))
            }
            Text(model.isSearching ? "No highlights match" : "No highlights yet").font(APType.sectionTitle).foregroundStyle(p.ink)
            Text(model.isSearching ? "Try fewer or other words." : "Read something in Focus (F) and press H on a passage. It shows here, by source.")
                .font(APType.sectionSub).foregroundStyle(p.dim).multilineTextAlignment(.center).frame(maxWidth: 320)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct HighlightGroupHeader: View {
    @Environment(\.apPalette) private var p
    var group: HighlightGroup

    var body: some View {
        let tint: Color = {
            if case .date(let b) = group.heading { return b == .today ? p.voice : b == .thisWeek ? HighlightsCopy.tint(p) : p.dim }
            return group.kind.hue.color(p)
        }()
        let symbol: String = {
            if case .date(let b) = group.heading { return b == .today ? "sun.max" : b == .thisWeek ? "calendar" : "tray" }
            return group.kind.symbol
        }()
        HStack(spacing: 8) {
            Image(systemName: symbol).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 20, height: 20)
                .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(tint.opacity(p.isDark ? 0.22 : 0.13)))
            Text(group.title).font(APType.groupLabel).foregroundStyle(p.ink).lineLimit(1)
            Text("\(group.entries.count)").font(.system(size: 11, weight: .semibold).monospacedDigit()).foregroundStyle(p.dim)
                .padding(.horizontal, 6).padding(.vertical, 1).background(Capsule().fill(p.card2)).fixedSize()
            Spacer(minLength: 0)
        }
        .help(helpText)
    }

    private var helpText: String {
        switch group.heading {
        case .date(let b): return b.help
        case .source:
            let n = group.highlightCount
            return "\(group.entries.count) item\(group.entries.count == 1 ? "" : "s"), \(n) highlight\(n == 1 ? "" : "s"). Their notes are in Highlights/\(HighlightExport.folderName(group.title))"
        }
    }
}

struct HighlightRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var entry: HighlightEntry
    /// Under its source's heading: the row leaves the source out.
    var bySource: Bool
    var selected: Bool
    var now: Date
    var calendar: Calendar
    var showInFinder: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            let hue = entry.kind.hue.color(p)
            Image(systemName: entry.kind.symbol).font(.system(size: 12, weight: .medium)).foregroundStyle(hue)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(hue.opacity(p.isDark ? 0.2 : 0.12)))
                .apHelp(entry.kind.title)
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.title).font(.system(size: 13.5 * APType.scale, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                HStack(spacing: 5) {
                    if !bySource { Text(entry.source).foregroundStyle(p.text).lineLimit(1).layoutPriority(-1); dot }
                    else if !entry.author.isEmpty, HighlightsLibrary.fold(entry.author) != HighlightsLibrary.fold(entry.source) {
                        Text(entry.author).foregroundStyle(p.text).lineLimit(1).layoutPriority(-1); dot
                    }
                    Text(HighlightsLibrary.day(entry.date, now: now, calendar: calendar)).foregroundStyle(p.dim).lineLimit(1).fixedSize()
                }
                .font(APType.meta)
                ForEach(Array(entry.matches.prefix(2).enumerated()), id: \.offset) { _, quote in
                    HStack(alignment: .top, spacing: 7) {
                        RoundedRectangle(cornerRadius: 1).fill(HighlightsCopy.tint(p).opacity(0.7)).frame(width: 2.5)
                        Text(quote).font(APType.rowVoice).foregroundStyle(p.text).lineLimit(2)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 4) {
                if hover || selected, entry.file != nil {
                    FeedIconButton(symbol: "folder", help: "Show in Finder (R): this item's note in the Highlights folder", action: showInFinder)
                }
                countBadge
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(selected ? p.selection : hover ? p.card2 : .clear))
        .overlay { if selected { FocusRing(shape: RoundedRectangle(cornerRadius: 8, style: .continuous)) } }
        .onHover { hover = $0 }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(entry.title), \(entry.source), \(entry.count) highlight\(entry.count == 1 ? "" : "s")"))
    }

    private var countBadge: some View {
        let tint = HighlightsCopy.tint(p)
        return HStack(spacing: 3) {
            Image(systemName: HighlightsCopy.symbol).font(.system(size: 9.5, weight: .semibold))
            Text("\(entry.count)").font(.system(size: 11.5, weight: .semibold).monospacedDigit())
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 7).padding(.vertical, 2)
        .background(Capsule().fill(tint.opacity(p.isDark ? 0.2 : 0.13)))
        .fixedSize()
        .padding(.top, 4)
        .apHelp("\(entry.count) highlight\(entry.count == 1 ? "" : "s"). Click the row to read it again in Focus")
    }

    private var dot: some View { Text("·").foregroundStyle(p.faint) }
}
