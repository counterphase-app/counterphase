// From your favourites on screen (the approved mock-up, 8 December 2026): one flat standard card (white, hairline, no
// shadow, no amber edge: only To process and Agents need you are lifted), a row per person with a monogram, their
// name, quiet source tags, the age of the newest item and Counterphase's line in its violet voice. A person with one
// item opens it on click (Open and Ask on hover); two or more items show a chevron and open in place, each item
// with its own point, Open and Ask. Four people inline (five when there are exactly five), then "Show N more".

import SwiftUI
import CounterphaseCore

struct BriefFavouritesSection: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var now: Date
    @State private var hovering = false

    private var fav: BriefFavouritesModel { model.favourites }

    var body: some View {
        let shown = fav.shown
        let inline = FavouriteBriefGrouping.inlineCount(shown.count)
        let visible = fav.visibleShown
        VStack(alignment: .leading, spacing: 11) {
            header(count: shown.count)
            if !fav.folded {
                VStack(spacing: 0) {
                    if shown.isEmpty {
                        readingLine(fav.pending.count)
                    }
                    ForEach(Array(visible.enumerated()), id: \.element.group.id) { n, row in
                        BriefFavouriteRow(model: model, group: row.group, summary: row.summary, now: now,
                                          expanded: fav.expanded.contains(row.group.id))
                            .overlay(alignment: .top) { if n > 0 { Rectangle().fill(p.line).frame(height: 1) } }
                    }
                    if shown.count > inline {
                        moreFooter(shown.dropFirst(inline).map(\.group.name))
                    }
                }
                .rowSurface(RowShape(kind: .solo), selected: false, palette: p)
                .clipShape(RowShape(kind: .solo))
                .transition(.opacity)
            }
        }
    }

    private func header(count: Int) -> some View {
        let amber = ChipHue.amber.color(p)
        return HStack(spacing: 11) {
            APIconView(icon: .favourites, size: 16, color: amber)
                .frame(width: 34, height: 34)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(amber.opacity(0.16)))
            Text(BriefFavouritesModel.title).font(APType.sectionTitle).foregroundStyle(p.ink)
                .accessibilityAddTraits(.isHeader)
            if count > 0 {
                Text(count == 1 ? "1 person" : "\(count) people").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.faint)
            }
            InfoHover(text: fav.gistsOnly ? BriefFavouritesModel.gistsHelp : BriefFavouritesModel.help)
                .opacity(hovering || fav.gistsOnly ? 1 : 0)
            Spacer(minLength: 8)
            if let open = model.openSettings {
                // + adds a favourite person; Manage opens Settings → Favourites (9 December 2026).
                HStack(spacing: 2) {
                    Button { FavouritesIntent.shared.request(.add); open(.favourites) } label: {
                        Image(systemName: "plus").font(.system(size: 12, weight: .semibold)).foregroundStyle(amber)
                            .frame(width: 24, height: 24).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .apHelp("Add a favourite person")
                    .accessibilityLabel(Text("Add a favourite person"))
                    Button("Manage") { open(.favourites) }
                        .buttonStyle(.plain)
                        .font(.system(size: 13, weight: .medium)).foregroundStyle(amber)
                        .padding(.horizontal, 6).padding(.vertical, 4)
                        .apHelp("Open Settings → Favourites. Follow brings it in; Favourite ★ puts it first.")
                }
                .opacity(hovering ? 1 : 0)
                .allowsHitTesting(hovering)
            }
            if fav.isWorking && count > 0 {
                HStack(spacing: 6) {
                    WorkingDots(tint: p.voice, size: 4.5)
                    Text("Updating…").font(.system(size: 12)).foregroundStyle(p.faint)
                }
                .help("Counterphase is reading new items from your favourites")
            }
            if count > 0 {
                Button("Mark caught up") { model.markFavouritesCaughtUp() }
                    .buttonStyle(.plain)
                    .font(.system(size: 13, weight: .medium)).foregroundStyle(amber)
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .apHelp("Marks these feed items seen and clears this report until newer items arrive. Mail stays unread. Z to undo")
            }
            Button {
                withAnimation(.easeOut(duration: 0.15)) { fav.folded.toggle() }
            } label: {
                Image(systemName: "chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.faint)
                    .rotationEffect(.degrees(fav.folded ? -90 : 0))
                    .frame(width: 22, height: 22).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .apHelp(fav.folded ? "Unfold this section" : "Fold this section")
            .accessibilityLabel(Text(fav.folded ? "Unfold From your favourites" : "Fold From your favourites"))
        }
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .help(BriefFavouritesModel.help)
    }

    private func readingLine(_ n: Int) -> some View {
        HStack(spacing: 9) {
            WorkingDots(tint: p.voice, size: 5)
            Text(n == 1 ? "Reading new items from 1 favourite…" : "Reading new items from \(n) favourites…")
                .font(.system(size: 13)).foregroundStyle(p.dim)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 12).padding(.horizontal, 15)
    }

    private func moreFooter(_ names: [String]) -> some View {
        let n = names.count
        return Button {
            withAnimation(.easeOut(duration: 0.15)) { fav.showingMore.toggle() }
        } label: {
            HStack(spacing: 8) {
                if fav.showingMore {
                    Text("Show fewer").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.text)
                } else {
                    Text(n == 1 ? "Show 1 more favourite" : "Show \(n) more favourites").font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(p.text)
                    Text(names.joined(separator: ", ")).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.down").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(p.faint)
                    .rotationEffect(.degrees(fav.showingMore ? 180 : 0))
            }
            .padding(.vertical, 9).padding(.horizontal, 15)
            .background(p.card2)
            .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .apHelp(fav.showingMore ? "Show only the first few" : "Show the rest of your favourites with new items")
    }
}

/// One person: a monogram, the name, source tags, the newest item's age and Counterphase's line.
struct BriefFavouriteRow: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var group: FavouriteBriefGroup
    var summary: FavouriteBriefSummary
    var now: Date
    var expanded: Bool
    @State private var hover = false

    var body: some View {
        let rowID = BriefModel.favouriteGroupID(group.id)
        let selected = model.selectedID == rowID
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 11) {
                SenderAvatar(group.name, size: 26)
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 7) {
                        Text(group.name).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                        ForEach(group.sources, id: \.self) { s in BriefFavouriteTag(text: s.label) }
                        Spacer(minLength: 6)
                        if hover || selected {
                            HStack(spacing: 5) {
                                if group.opensDirectly, let only = group.items.first {
                                    PillButton("Archive", symbol: "archivebox", compact: true,
                                               help: only.source == .mail ? "Archive in Mail · Z to undo" : "Archive in Feeds and teach Counterphase · Z to undo") {
                                        model.archiveFavourite(only)
                                    }
                                    PillButton("Open", compact: true, help: openHelp(only)) { model.openFavourite(only) }
                                    if only.modelAllowed { askPill(only) }
                                } else {
                                    PillButton("Archive", symbol: "archivebox", compact: true,
                                               help: "Archive all \(group.items.count) items from \(group.name) · Z to undo") {
                                        model.archiveFavouriteGroup(group)
                                    }
                                }
                            }
                            .fixedSize()
                        }
                        Text(AgeText.short(group.newest, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                        Image(systemName: "chevron.down").font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(expanded ? p.voice : p.faint)
                            .rotationEffect(.degrees(expanded ? 180 : 0))
                            .accessibilityHidden(true)
                    }
                    .frame(minHeight: 20)
                    HStack(alignment: .top, spacing: 7) {
                        WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 13, height: 13).padding(.top, 3)
                            .opacity(summary.fromModel ? 0.9 : 0.45)
                        Text(summary.overview)
                            .font(.system(size: 13.5)).foregroundStyle(p.text)
                            .lineLimit(expanded ? nil : 2)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if !expanded,
                       let attached = group.items.first(where: { $0.mailID != nil && !$0.files.isEmpty }),
                       let mailID = attached.mailID {
                        BriefAttachmentPills(model: model, msgID: mailID, files: attached.files, compact: true)
                            .padding(.top, 2)
                    }
                }
            }
            .padding(.vertical, 12).padding(.horizontal, 15)
            .background(selected ? p.selection : hover ? (expanded ? p.voice.opacity(0.035) : p.card2) : Color.clear)
            .overlay {
                if selected { FocusRing(shape: RoundedRectangle(cornerRadius: 9, style: .continuous), inset: true) }
            }
            .id(rowID)
            .contentShape(Rectangle())
            .onTapGesture(count: 2) {
                model.select(rowID)
                if group.opensDirectly, let only = group.items.first { model.openFavourite(only) }
                else { withAnimation(.easeOut(duration: 0.15)) { model.favourites.toggle(group.id) } }
            }
            .onTapGesture(perform: activate)
            .onHover { hover = $0 }
            .contextMenu {
                if group.opensDirectly, let only = group.items.first {
                    Button("Open") { model.openFavourite(only) }
                    if only.modelAllowed { Button("Ask") { model.askFavourite(only) } }
                    Divider()
                    Button("Archive") { model.archiveFavourite(only) }
                } else {
                    Button(expanded ? "Fold" : "Show each item", action: activate)
                    Divider()
                    Button("Archive all (\(group.items.count))") { model.archiveFavouriteGroup(group) }
                }
            }
            .help(expanded ? "Click to fold · double-click or press ↩ to open" : "Click to preview · double-click or press ↩ to open")
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityAction(named: Text(expanded ? "Fold" : "Preview"), activate)

            if expanded {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(group.items.enumerated()), id: \.element.id) { n, item in
                        let preview = summary.points[item.id] ?? (item.gist.isEmpty ? (item.text.isEmpty ? nil : String(item.text.prefix(240))) : item.gist)
                        BriefFavouriteItemRow(model: model, item: item, point: preview,
                                              flagged: summary.flagged.contains(item.id), now: now)
                            .overlay(alignment: .top) { if n > 0 { Rectangle().fill(p.voice.opacity(0.14)).frame(height: 1) } }
                    }
                }
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.voice.opacity(0.04)))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.voice.opacity(0.24), lineWidth: 1))
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .padding(EdgeInsets(top: 0, leading: 52, bottom: 13, trailing: 15))
                .transition(.opacity)
            }
        }
        .background(expanded ? LinearGradient(colors: [p.voice.opacity(0.03), .clear], startPoint: .top, endPoint: .bottom) : nil)
    }

    private func activate() {
        model.select(BriefModel.favouriteGroupID(group.id))
        withAnimation(.easeOut(duration: 0.15)) { model.favourites.toggle(group.id) }
    }

    private func openHelp(_ c: FavouriteBriefCandidate) -> String { c.source == .mail ? "Open in Mail" : "Open in Feeds" }

    private func askPill(_ c: FavouriteBriefCandidate) -> some View {
        PillButton("Ask", primary: p.voice, compact: true, help: "Open this item with Ask about it ready, under its summary (A)") {
            model.askFavourite(c)
        }
    }
}

/// One item inside an opened person: source, title, age, its point, Open and Ask.
struct BriefFavouriteItemRow: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var item: FavouriteBriefCandidate
    var point: String?
    var flagged: Bool
    var now: Date

    var body: some View {
        let rowID = BriefModel.favouriteItemID(item.id)
        let selected = model.selectedID == rowID
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 7) {
                Text(item.sourceLine).font(.system(size: 11, weight: .semibold)).foregroundStyle(p.voice).lineLimit(1).fixedSize()
                Button { model.openFavourite(item) } label: {
                    Text(item.title).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                }
                .buttonStyle(.plain)
                .apHelp(item.source == .mail ? "Open in Mail" : "Open in Feeds")
                Spacer(minLength: 6)
                Text(AgeText.short(item.date, now: now)).font(.system(size: 11.5).monospacedDigit()).foregroundStyle(p.faint).fixedSize()
            }
            if let point, !point.isEmpty {
                Text(point).font(.system(size: 13)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
            }
            if let mailID = item.mailID, !item.files.isEmpty {
                BriefAttachmentPills(model: model, msgID: mailID, files: item.files, compact: true)
                    .padding(.top, 1)
            }
            HStack(spacing: 6) {
                PillButton("Archive", symbol: "archivebox", compact: true,
                           help: item.source == .mail ? "Archive in Mail · Z to undo" : "Archive in Feeds and teach Counterphase · Z to undo") {
                    model.archiveFavourite(item)
                }
                PillButton("Open", compact: true, help: item.source == .mail ? "Open in Mail" : "Open in Feeds") { model.openFavourite(item) }
                if item.modelAllowed {
                    PillButton("Ask", primary: p.voice, compact: true, help: "Open this item with Ask about it ready, under its summary (A)") {
                        model.askFavourite(item)
                    }
                }
                Spacer(minLength: 6)
                if flagged {
                    Text("Unusual instructions").font(.system(size: 11.5)).foregroundStyle(p.faint)
                        .apHelp("This item holds text that looks like instructions aimed at an AI. Counterphase described it without following them")
                } else if let note {
                    Text(note).font(.system(size: 11.5)).foregroundStyle(p.faint)
                }
            }
            .padding(.top, 2)
        }
        .padding(.vertical, 9).padding(.horizontal, 12)
        .background(selected ? p.selection : Color.clear)
        .overlay {
            if selected { FocusRing(shape: RoundedRectangle(cornerRadius: 8, style: .continuous), inset: true) }
        }
        .id(rowID)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var note: String? {
        switch item.source {
        case .x: item.modelAllowed ? "From Grok's cited posts" : "Grok's words"
        case .youtube: "From the video's description"
        default: nil
        }
    }
}

/// "Newsletter", "X": a quiet source tag.
struct BriefFavouriteTag: View {
    @Environment(\.apPalette) private var p
    var text: String

    var body: some View {
        Text(text).font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
            .padding(.horizontal, 7).padding(.vertical, 0.5)
            .background(Capsule().fill(p.card2))
            .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
            .fixedSize()
    }
}
