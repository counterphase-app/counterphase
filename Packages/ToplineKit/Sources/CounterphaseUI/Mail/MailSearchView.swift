// R2-A search results: newest first, a tier badge on each (where it lives, for mail beyond the list), the coverage
// line at the foot.

import SwiftUI
import CounterphaseCore

struct MailSearchResults: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: MailViewModel

    var body: some View {
        if staticRendering {
            Color.clear.overlay(alignment: .top) { content.fixedSize(horizontal: false, vertical: true) }.clipped()
        } else {
            ScrollView { content }
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 6) {
            AskBar(model: model.ask, tint: p.mail, field: false).padding(.top, 8)     // an answer stays while you search
            scopeRow.padding(.top, 10)
            Text(model.searchHeading).font(APType.sectionSub).foregroundStyle(p.dim).padding(.top, 4).padding(.bottom, 4)
            if model.searchResults.isEmpty, !(model.searchText ?? "").trimmingCharacters(in: .whitespaces).isEmpty {
                EmptyNote(text: "Nothing on this Mac matches. Try fewer words, or from:, to:, is:held, has:link, in:sent, in:archive, in:<folder>.")
            }
            let accounts = model.accounts
            ForEach(model.searchResults) { item in
                SearchResultRow(item: item, place: model.searchPlace(item), selected: model.openID == item.id,
                                narrow: model.layout == .split, clock: model.clock,
                                accountBadge: accounts.badge(for: item.account), attributionModel: model)
                    .contentShape(Rectangle())
                    .onTapGesture { model.openResult(item) }
            }
            HStack(spacing: 6) {
                Image(systemName: "lock").font(.system(size: 10))
                Text(model.searchCoverage + " · " + MailSearch.operators)
            }
            .font(APType.footer).foregroundStyle(p.faint)
            .help(model.searchIndex == nil ? "" : MailSearch.coverageHelp)
            .padding(.top, 14)
        }
        .frame(maxWidth: APLayout.contentMax)
        .padding(.horizontal, model.layout == .split ? 16 : 28)
        .padding(.bottom, 40)
        .frame(maxWidth: .infinity, alignment: .top)
    }

    /// Scope chips under search: All · Sent · Archived (one click lists Sent or Archived without typing operators).
    private var scopeRow: some View {
        let current = MailSearchQuery.parse(model.searchText ?? "")
        let active: String = current.sent ? "sent" : (current.archived ? "archive" : "all")
        return HStack(spacing: 6) {
            scopeChip("All", selected: active == "all") { applyScope(nil) }
            scopeChip("Sent", selected: active == "sent") { applyScope("in:sent") }
            scopeChip("Archived", selected: active == "archive") { applyScope("in:archive") }
            Spacer(minLength: 0)
        }
    }

    private func scopeChip(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 12, weight: selected ? .semibold : .medium))
                .foregroundStyle(selected ? p.mail : p.dim)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(Capsule().fill(selected ? p.mail.opacity(0.14) : p.card))
                .overlay(Capsule().strokeBorder(selected ? p.mail.opacity(0.35) : p.line))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    private func applyScope(_ token: String?) {
        let raw = model.searchText ?? ""
        let kept = MailSearchQuery.tokens(raw).filter {
            let l = $0.lowercased()
            return l != "in:sent" && l != "in:archive" && l != "in:archived"
        }
        let next = ([token].compactMap { $0 } + kept).joined(separator: " ")
        model.setSearch(next)
    }
}

/// One result: sender, subject, the gist or why, the tier badge (or where it lives, beyond the list), the time.
struct SearchResultRow: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    /// "Archived", "Sent", a folder, "Inbox": mail beyond the list, in a quiet grey badge in place of the tier.
    var place: String? = nil
    var selected: Bool
    var narrow: Bool
    var clock: MailClock
    var accountBadge: MailAccountInfo? = nil
    /// Search still finds an agent's mail: its chip says whose it is (and corrects it).
    var attributionModel: MailViewModel? = nil

    var body: some View {
        let badge = place ?? MailPresentation.tierBadge(item)
        let line = MailPresentation.rowLine(for: item, showWhy: true)
        let displayWho = item.mine && !item.toLine.isEmpty ? "To \(item.toLine)" : item.from
        HStack(spacing: 10) {
            if item.mine {
                ZStack {
                    Circle().fill(p.mail.opacity(0.16)).frame(width: 24, height: 24)
                    Image(systemName: "paperplane.fill").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.mail)
                }
            } else {
                SenderAvatar(item.from, size: 24)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(displayWho).font(APType.row).foregroundStyle(p.ink).lineLimit(1)
                    if let accountBadge {
                        MailAccountBadgeView(account: accountBadge)
                    }
                    CategoryChip(badge, hue: place != nil || badge == "Held back" ? .grey : badge == "Matters now" ? .coral : badge == "Later" || badge == "Worth reading" ? .violet : .blue)
                    if let attributionModel { AttributionChip(item: item, model: attributionModel).fixedSize() }
                }
                Text(item.subject).font(APType.row).foregroundStyle(p.text).lineLimit(1)
                if !line.text.isEmpty {
                    Text(line.text).font(line.isWhy ? APType.whyInline : .system(size: 12.5))
                        .foregroundStyle(line.isWhy ? p.voice : p.dim).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            Text(clock.short(item.ts)).font(APType.time).foregroundStyle(p.faint).fixedSize()
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .background(RowShape(kind: .solo).fill(selected ? p.selection : .clear))
        .rowSurface(RowShape(kind: .solo), selected: selected, palette: p)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(badge). \(item.from): \(item.subject)"))
    }
}
