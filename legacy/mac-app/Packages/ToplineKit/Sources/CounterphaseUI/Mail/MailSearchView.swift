// R2-A search results: newest first, a tier badge on each (where it lives, for mail beyond the list), the coverage
// line at the foot.

import SwiftUI
import CounterphaseCore

/// Groups search results into conversations (newest first) so a 7-message thread shows as one row instead of 7 duplicates.
enum MailSearchThreads {
    struct Thread: Identifiable, Equatable {
        var lead: MailItem
        var items: [MailItem]
        var id: Int64 { lead.id }
        var count: Int { items.count }
    }

    static func group(_ items: [MailItem], conversations: [Int64: String] = [:]) -> [Thread] {
        var threads: [Thread] = []
        var byConv: [String: Int] = [:]
        var bySubject: [String: Int] = [:]
        for item in items {
            let norm = MailThreads.normalisedSubject(item.subject)
            let convKey = conversations[item.id].map { "\(item.account)\u{1F}\($0)" }
            let subjKey = (!norm.isEmpty && norm != "(no subject)") ? "\(item.account)\u{1F}\(norm)" : nil
            if let convKey, let idx = byConv[convKey] {
                threads[idx].items.append(item)
                if let subjKey, bySubject[subjKey] == nil { bySubject[subjKey] = idx }
                continue
            }
            if let subjKey, let idx = bySubject[subjKey],
               abs(threads[idx].lead.ts - item.ts) <= MailThreads.conversationWindow {
                threads[idx].items.append(item)
                if let convKey, byConv[convKey] == nil { byConv[convKey] = idx }
                continue
            }
            let idx = threads.count
            threads.append(Thread(lead: item, items: [item]))
            if let convKey { byConv[convKey] = idx }
            if let subjKey { bySubject[subjKey] = idx }
        }
        return threads
    }
}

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
        let threads = MailSearchThreads.group(model.searchResults, conversations: model.conversations)
        return VStack(alignment: .leading, spacing: 6) {
            AskBar(model: model.ask, tint: p.mail, field: false).padding(.top, 8)     // an answer stays while you search
            scopeRow.padding(.top, 10)
            let heading: String = {
                guard threads.count != model.searchResults.count, !threads.isEmpty else { return model.searchHeading }
                return "\(threads.count) \(threads.count == 1 ? "conversation" : "conversations") (\(model.searchResults.count) messages), newest first"
            }()
            Text(heading).font(APType.sectionSub).foregroundStyle(p.dim).padding(.top, 4).padding(.bottom, 4)
            if threads.isEmpty, !(model.searchText ?? "").trimmingCharacters(in: .whitespaces).isEmpty {
                EmptyNote(text: "Nothing on this Mac matches. Try fewer words, or from:, to:, is:held, has:link, in:sent, in:archive, in:<folder>.")
            }
            let accounts = model.accounts
            ForEach(threads) { thread in
                let item = thread.lead
                let selected = thread.items.contains { $0.id == model.openID }
                SearchResultRow(item: item, threadItems: thread.items, place: model.searchPlace(item), selected: selected,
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
        let draftCount = model.localDrafts.count
        return HStack(spacing: 6) {
            scopeChip("Inbox", selected: false) { model.showingDrafts = false; model.endSearch() }
            scopeChip(draftCount > 0 ? "Drafts \(draftCount)" : "Drafts", selected: false) { model.showDrafts() }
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

/// One result (or grouped conversation): sender/participants, subject, the gist or why, the tier badge, the time.
struct SearchResultRow: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    /// All matching items in this conversation (1 for a standalone result).
    var threadItems: [MailItem] = []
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
        let isThread = threadItems.count > 1
        let displayWho: String = {
            if isThread, let who = MailThreads.participantsLine(threadItems) { return who }
            return item.mine && !item.toLine.isEmpty ? "To \(item.toLine)" : item.from
        }()
        HStack(spacing: 10) {
            if item.mine && !isThread {
                ZStack {
                    Circle().fill(p.mail.opacity(0.16)).frame(width: 24, height: 24)
                    Image(systemName: "paperplane.fill").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.mail)
                }
            } else {
                let avatarName = threadItems.first(where: { !$0.mine })?.from ?? item.from
                SenderAvatar(avatarName, size: 24)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(displayWho).font(APType.row).foregroundStyle(p.ink).lineLimit(1)
                    if isThread && MailThreads.participantsLine(threadItems) == nil {
                        Text("\(threadItems.count)")
                            .font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim).monospacedDigit()
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Capsule().fill(p.card2))
                    }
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
        .accessibilityLabel(Text("\(badge). \(displayWho): \(item.subject)"))
    }
}
