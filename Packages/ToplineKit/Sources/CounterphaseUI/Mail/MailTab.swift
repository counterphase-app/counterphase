// The Mail tab: two panes on a desktop window (the list at its dragged width │ the reader), one column on a narrow one
// (Mail/MailSplitView.swift). The list pane below keeps the feed lazy and its rows equatable (MailFeedList.swift).

import SwiftUI
import Combine
import CounterphaseConfig
import CounterphaseCore

public struct MailTab: View {
    @Environment(\.apPalette) private var p
    @Environment(\.appearsActive) private var appearsActive
    @Bindable var model: MailViewModel
    var widths: PanelWidths
    /// Room the right-hand panel gave up to a mail pushed over the list, counted as taken (ShellModel.mailAside).
    var aside: CGFloat
    @SceneStorage("counterphase.mail.accountFilter") private var storedAccountFilter = ""
    @State private var layout: MailLayout = .split
    @State private var clampedListWidth: CGFloat
    @State private var liveWidth = LiveWidthRef()

    /// `widths` keeps the list's dragged width (the shell's, saved across launches); previews and tests may omit it.
    public init(model: MailViewModel, widths: PanelWidths? = nil, aside: CGFloat = 0) {
        let w = widths ?? PanelWidths()
        self.model = model
        self.widths = w
        self.aside = aside
        _clampedListWidth = State(initialValue: w.mailList)
    }

    public var body: some View {
        // Track only the discrete layout mode and clamped list width via onGeometryChange so resizing the window
        // smoothly stretches the reader without invalidating the list/reader SwiftUI tree on every pixel.
        MailSplitView(model: model, widths: widths, layout: layout, listWidth: clampedListWidth, liveWidth: liveWidth)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onGeometryChange(for: CGFloat.self, of: \.size.width) { newWidth in
                liveWidth.width = newWidth
                let nextLayout = MailSplitLayout.mode(width: newWidth - aside, current: layout)
                let nextList = MailSplitLayout.listWidth(stored: widths.mailList, content: newWidth)
                if nextLayout != layout { layout = nextLayout }
                if abs(nextList - clampedListWidth) >= 1 { clampedListWidth = nextList }
            }
            .onChange(of: widths.mailList) { _, stored in
                let nextList = MailSplitLayout.listWidth(stored: stored, content: liveWidth.width)
                if abs(nextList - clampedListWidth) >= 1 { clampedListWidth = nextList }
            }
            .onChange(of: aside) { _, newAside in
                let nextLayout = MailSplitLayout.mode(width: liveWidth.width - newAside, current: layout)
                if nextLayout != layout { layout = nextLayout }
            }
            .onAppear { model.setLayout(layout); model.keepReaderFilled() }
            .onChange(of: layout) { _, new in model.setLayout(new) }
        .background(p.background)
        .background { shortcuts }
        .onAppear {
            model.windowActive = appearsActive
            model.restoreAccountFilter(storedAccountFilter)
            storedAccountFilter = model.accountFilter ?? ""
        }
        .onDisappear { model.setLayout(.single); model.heldCue.leftMail() }      // off screen: nothing opens mail behind another tab
        .onChange(of: appearsActive) { _, on in model.windowActive = on }
        // Settings → Mail changed the calmness or the organisation: the list follows at once.
        .onReceive(NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification).receive(on: RunLoop.main)) { _ in
            model.reloadListModes()
        }
        .onChange(of: model.accountFilter) { _, new in storedAccountFilter = new ?? "" }
        .onChange(of: model.accounts) { _, _ in
            if model.accountFilter == nil, !storedAccountFilter.isEmpty { storedAccountFilter = "" }
        }
        .overlay(alignment: .bottomTrailing) {
            if let compose = model.newCompose {
                DockedNewMailComposer(model: model, compose: compose)
            }
        }
    }

    /// ⌘N writes a new email; ⌘F searches and ⌘K puts the keyboard in the bar; ⌘R syncs mail. ⌘Z and plain keys go through the shell.
    private var shortcuts: some View {
        ZStack {
            Button("New message") { model.openNewMail() }.keyboardShortcut("n", modifiers: .command)
            Button("Search") { model.beginSearch() }.keyboardShortcut("f", modifiers: .command)
            Button("Search or ask") { model.omni.focus() }.keyboardShortcut("k", modifiers: .command)
            // ⌘R syncs mail now (⇧⌘R stays Sync Now for everything).
            Button("Sync mail") { model.syncNow?() }.keyboardShortcut("r", modifiers: .command)
        }
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
    }
}

/// The list pane: the search field and the feed (or the search results). It reads the selection, never the open mail,
/// so moving through mail redraws two rows here and the reader beside it. `layout` sets its density: `.split` is the
/// narrow list beside the reader (compact rows throughout), `.single` the full-width column with "Matters now" cards.
struct MailListPane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var model: MailViewModel
    var layout: MailLayout
    @AppStorage("counterphase.mail.folderTipDismissed") private var folderTipDismissed = false

    private var beside: Bool { layout == .split }

    var body: some View {
        VStack(spacing: 0) {
            toolbar.zIndex(1)       // a long request in the bar drops over the list, never under it
            if !model.isSearching {
                let draftCount = model.localDrafts.count
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) {
                        mailboxChips(draftCount: draftCount)
                        Spacer(minLength: 8)
                        mailboxControls
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            mailboxChips(draftCount: draftCount)
                            Spacer(minLength: 0)
                        }
                        HStack(spacing: 6) {
                            mailboxControls
                            Spacer(minLength: 0)
                        }
                    }
                }
                .frame(maxWidth: APLayout.contentMax)
                .padding(.horizontal, beside ? 16 : 28)
                .padding(.top, 6).padding(.bottom, 2)
                .frame(maxWidth: .infinity)
            } else if model.accounts.showsBadges {
                HStack(spacing: 8) {
                    MailAccountFilterMenu(model: model)
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: APLayout.contentMax)
                .padding(.horizontal, beside ? 16 : 28)
                .padding(.top, 4).padding(.bottom, 2)
                .frame(maxWidth: .infinity)
            }
            if model.isSearching { MailSearchResults(model: model) }
            else if model.showingDrafts { MailDraftsList(model: model) }
            else {
                if !folderTipDismissed && !staticRendering && !model.items.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "folder").font(.system(size: 11)).foregroundStyle(p.faint)
                        Text("Have rules that sort mail into folders? Pick which folders Counterphase watches in Settings → Accounts.")
                            .font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(2)
                        Spacer(minLength: 4)
                        Button { folderTipDismissed = true } label: {
                            Image(systemName: "xmark").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.faint)
                                .frame(width: 20, height: 20).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help("Dismiss tip")
                    }
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
                    .frame(maxWidth: APLayout.contentMax)
                    .padding(.horizontal, beside ? 16 : 28)
                    .padding(.top, 4)
                    .frame(maxWidth: .infinity)
                }
                list
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    @ViewBuilder
    private func mailboxChips(draftCount: Int) -> some View {
        mailboxChip("Inbox", selected: !model.showingDrafts) { model.showingDrafts = false }
        mailboxChip(draftCount > 0 ? "Drafts \(draftCount)" : "Drafts", selected: model.showingDrafts) { model.showDrafts() }
        mailboxChip("Sent", selected: false) { model.showingDrafts = false; model.setSearch("in:sent") }
        mailboxChip("Archived", selected: false) { model.showingDrafts = false; model.setSearch("in:archive") }
    }

    @ViewBuilder
    private var mailboxControls: some View {
        if !model.showingDrafts {
            // How the inbox is organised, and how much it shows up front (0.1.2, Components/ListModeMenus.swift).
            OrganizationMenu(value: model.organization, mail: true, tint: p.mail, set: { model.setOrganization($0) })
            CalmnessMenu(value: model.calmness, key: FeedCalmness.mailKey, tint: p.mail, set: { model.setCalmness($0) })
        }
        if model.accounts.showsBadges {
            MailAccountFilterMenu(model: model)
        }
    }

    private func mailboxChip(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 12, weight: selected ? .semibold : .medium))
                .lineLimit(1)
                .fixedSize()
                .foregroundStyle(selected ? p.mail : p.dim)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(Capsule().fill(selected ? p.mail.opacity(0.14) : p.card))
                .overlay(Capsule().strokeBorder(selected ? p.mail.opacity(0.35) : p.line))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    /// The tab's title and subtitle, and the search field.
    private var toolbar: some View {
        HStack(alignment: .center, spacing: 12) {
            if !beside {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Mail").font(APType.sectionTitle).foregroundStyle(p.ink)
                    Text(MailPresentation.tabSubtitle).font(APType.sectionSub).foregroundStyle(p.faint)
                }
                Spacer(minLength: 0)
                heldCue
            }
            // One bar (Ask/OmnibarView.swift): typing searches at once; ↩ asks, unless ↑ ↓ stepped to a result.
            OmnibarField(model: model.omni, ask: model.ask, title: MailPresentation.omnibarTitle,
                         example: beside ? nil : model.ask.placeholderExample, tint: p.mail,
                         clearsWhenEmpty: model.isSearching, quickAdd: model.ask.services.quickAdd?())
                .frame(maxWidth: beside ? .infinity : 460)
            if beside { heldCue }       // beside the reader: after the search field, just the dot and the count
            Button { model.openNewMail() } label: {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(p.mail)
                    .frame(width: 28, height: 28)
                    .background(Circle().fill(p.card))
                    .overlay(Circle().strokeBorder(p.line))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help("New message (⌘N)")
            .accessibilityLabel("New message")
            if let sync = model.syncNow {
                RefreshButton(spinning: model.syncing, help: "Sync mail now (⌘R)", action: sync)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25),
                   value: model.heldCue.cue.shows && !model.heldCue.headerOnScreen)
        .frame(maxWidth: APLayout.contentMax)
        .padding(.horizontal, beside ? 16 : 28)
        .padding(.top, 16).padding(.bottom, 4)
        .frame(maxWidth: .infinity)
    }

    /// Held back since you last looked (HeldCue.swift): quiet, right-aligned on the title row, never at 0, and not
    /// while Held back's own header is on screen. Beside the reader it is just the dot and the count.
    @ViewBuilder private var heldCue: some View {
        let held = model.heldCue
        if held.cue.shows && !held.headerOnScreen && !model.isSearching {
            HeldCueButton(cue: held.cue, compact: beside) { model.showHeldBack() }
                .transition(.opacity)
        }
    }

    @ViewBuilder private var list: some View {
        if staticRendering {
            // An overlay does not take part in layout, so a tall feed is clipped at the bottom, not centred.
            Color.clear
                .overlay(alignment: .top) { feed.fixedSize(horizontal: false, vertical: true) }
                .clipped()
                .overlay(alignment: .top) { arrivalsPill }
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    // A mail that leaves after an action (archive, a sent reply) fades and the rows close up; new
                    // mail inserted at the top slides in over 250 ms; none with Reduce Motion. Only the row ids are
                    // compared, once per change.
                    feed.animation(reduceMotion ? nil : .easeOut(duration: model.arrivals.inserted.isEmpty ? 0.18 : 0.25),
                                   value: model.rows.map(\.id))
                }
                    .scrollIndicators(.automatic)
                    .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top <= 4 } action: { _, top in
                        model.listAtTop = top
                    }
                    .onChange(of: model.selectedID) { _, id in
                        guard let id else { return }
                        withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(id) }
                    }
                    .onChange(of: model.items.isEmpty) { _, empty in
                        if !empty { everLoadedMail = true }
                    }
                    // A row opened in place may run past the bottom: bring the whole card into view.
                    .onChange(of: model.peekID) { _, id in
                        guard let id else { return }
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { proxy.scrollTo(id) }
                    }
                    // The held-back cue (here or on the Brief): Held back at the top. The Brief asks before this list
                    // exists, so a request still pending is taken when it appears.
                    .onChange(of: model.heldCue.scrollRequest) { scrollToHeld(proxy) }
                    .onAppear { if model.heldCue.scrollPending { scrollToHeld(proxy) } }
                    .onChange(of: model.scrollToTopRequest) {
                        guard let first = model.rows.first?.id else { return }
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { proxy.scrollTo(first, anchor: .top) }
                    }
                    // Over the list, not in it: showing the pill moves no row and keeps the scroll position.
                    .overlay(alignment: .top) { arrivalsPill }
                    // Floating drop dock shown only while dragging a mail item (isolated observer: zero row rebuilds).
                    .overlay(alignment: .bottom) { MailDragDropDock(model: model) }
                    .overlay(alignment: .bottom) { MailBulkSelectionBar(model: model) }
            }
        }
    }

    private func scrollToHeld(_ proxy: ScrollViewProxy) {
        model.heldCue.scrolled()
        guard model.rows.contains(where: { $0.id == "h:rest" }) else { return }
        // On the next turn, once the rows the request opened are laid out.
        DispatchQueue.main.async {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { proxy.scrollTo("h:rest", anchor: .top) }
        }
    }

    /// A mail row inside a Held back group ("i:newsletter:42").
    private static func inHeldGroup(_ row: MailRow) -> Bool {
        let parts = row.id.split(separator: ":")
        return parts.count == 3 && parts[0] == "i" && HeldBulk.eligible(String(parts[1]))
    }

    /// Lazy in the scroll view; each row redraws only when its own inputs change (MailFeedList.swift).
    @State private var everLoadedMail = false

    private var feed: some View {
        let rows = model.rows
        let selectedID = model.selectedID, multiSelected = model.multiSelectedIDs, peekID = model.peekID, narrow = beside, clock = model.clock
        let summarising = model.summarising, insights = model.insights, expanded = model.expanded
        let bulkConfirm = model.bulkConfirm, overflowID = model.overflowID, checkmark = model.checkmark
        let held = rows.first { if case .head(.held, _) = $0.kind { true } else { false } }?.count ?? 0
        let chipsUnder = model.feedbackPrompt.flatMap { chipAnchor(for: $0.itemID, in: rows) }
        let bar = model.taught?.bar
        let heldModel = model.heldCue, highlighted = heldModel.highlighted
        let accounts = model.accounts
        let barUnder = bar.flatMap { b in b.anchor.hasPrefix("mail:") ? Int64(b.anchor.dropFirst(5)).flatMap { chipAnchor(for: $0, in: rows) } : nil }
        let heldBlock = MailHeldBlock.shapes(rows, peekID: model.peekID)
        return FeedStack(lazy: !staticRendering) {
            AskBar(model: model.ask, tint: p.mail, field: false)     // the answer; the field is the bar above
                .padding(.top, 4)
                .padding(.bottom, 2)
                .id("mail-ask")
            if let followUps = model.followUps, !model.isSearching {
                MailWaitingLine(center: followUps)       // Track (W): "Waiting · N", folded, only when there is some
                    .id("mail-waiting")
            }
            if !staticRendering && !everLoadedMail && model.syncing && model.items.isEmpty && !model.isSearching && !model.showingDrafts {
                FirstLoadCard(
                    tint: p.mail,
                    title: "Preparing your mail…",
                    detail: "Fetching your inbox and sorting what matters."
                )
                .padding(.top, 24)
                .transition(.opacity)
            }
            ForEach(Array(rows.enumerated()), id: \.element.id) { n, row in
                let item = row.item
                MailFeedRowView(model: model, row: row,
                                selected: row.id == selectedID || (item.map { multiSelected.contains($0.id) } ?? false),
                                peeked: row.id == peekID, narrow: narrow,
                                compactCards: narrow, clock: clock, summarising: item.map { summarising.contains($0.id) } ?? false,
                                insight: item.flatMap { insights[$0.id] },
                                relatedOpen: item.map { expanded.contains(MailFeed.threadKey($0.id)) } ?? false,
                                heldCount: held, bulkConfirm: row.group.flatMap { g in bulkConfirm?.cat == g.cat ? bulkConfirm : nil },
                                prompt: row.id == chipsUnder ? model.feedbackPrompt : nil,
                                overflowShown: item.map { $0.id == overflowID } ?? false, checkmark: checkmark,
                                bar: row.id == barUnder ? bar : nil,
                                heldNew: row.group.map { heldModel.newCount(in: $0, highlighted: highlighted) } ?? 0,
                                heldDot: !highlighted.isEmpty && item.map { highlighted.contains($0.id) } == true && Self.inHeldGroup(row),
                                accountBadge: item.flatMap { accounts.badge(for: $0.account) },
                                heldShape: heldBlock[row.id],
                                forwarded: item.map { model.forwards(for: $0.id).count } ?? 0)
                    .equatable()
                    .padding(.top, spacing(before: n, in: rows, heldBlock: heldBlock))
                    .id(row.id)
                    .transition(arrived(row) ? .asymmetric(insertion: .move(edge: .top).combined(with: .opacity), removal: .opacity) : .opacity)
                    .zIndex(row.id == selectedID ? 1 : 0)
            }
        }
        .frame(maxWidth: APLayout.contentMax)
        .padding(.horizontal, beside ? 12 : 28)
        .padding(.top, 6)
        .padding(.bottom, 60)
        .frame(maxWidth: .infinity, alignment: .top)
    }

    /// A row inserted in place just now (it slides in from above).
    private func arrived(_ row: MailRow) -> Bool {
        guard let id = row.item?.id else { return false }
        return model.arrivals.inserted.contains(id)
    }

    /// "N new" above the list while arrivals wait; hover names the senders, a click shows them and scrolls up.
    @ViewBuilder private var arrivalsPill: some View {
        let waiting = model.bufferedItems
        if !waiting.isEmpty {
            ArrivalsPillView(count: waiting.count, senders: ArrivalsPill.senders(waiting)) { model.mergeArrivals() }
                .padding(.top, 8)
                .transition(reduceMotion ? .identity : .move(edge: .top).combined(with: .opacity))
        }
    }

    /// The row the scope chips follow: the mail's (selected) row, or the last of the updates folded under its card.
    private func chipAnchor(for id: Int64, in rows: [MailRow]) -> String? {
        guard let start = rows.firstIndex(where: { $0.item?.id == id && $0.id == model.selectedID })
                ?? rows.firstIndex(where: { $0.item?.id == id }) else { return nil }
        var n = start
        while n + 1 < rows.count, rows[n + 1].id.hasPrefix("i:x\(id):") { n += 1 }
        return rows[n].id
    }

    /// The prototype's margins: sections 26, cards 12, group lines 8 (6 between two), Recent rows 6.
    private func spacing(before n: Int, in rows: [MailRow], heldBlock: [String: RowShape.Kind] = [:]) -> CGFloat {
        let row = rows[n]
        let prev = n > 0 ? rows[n - 1] : nil
        // Held back's lines and their opened mail join into one block, the hairlines shared.
        if let shape = heldBlock[row.id], shape != .groupTop, shape != .solo { return -1 }
        switch row.kind {
        case .head: return 26
        case .card where beside && row.id != model.peekID:
            // Beside the reader a card is a compact row (MailFeedList.swift), spaced like one.
            // Lifted rows (Matters now) breathe a little more than standard ones.
            if let prev, case .head = prev.kind { return 10 }
            return 8
        case .card: return prev.map { if case .head = $0.kind { 4 } else { 14 } } ?? 14
        case .group:
            if let prev, case .group(let g) = prev.kind, !g.open { return 6 }
            if let prev, case .head = prev.kind { return 12 }
            return 8
        case .compact(_, _, let solo, let attachment):
            if row.id == model.peekID { return prev.map { if case .head = $0.kind { 4 } else { 12 } } ?? 12 }
            if attachment != .none { return n > 0 && rows[n - 1].id == model.peekID ? 12 : -1 }
            if solo, let prev, case .head = prev.kind { return 10 }
            return 6
        }
    }
}

// MARK: - Arrivals pill

/// "↑ 3 new": a small mail-tinted capsule floating at the top of the list.
struct ArrivalsPillView: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var count: Int
    var senders: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "arrow.up").font(.system(size: 10, weight: .semibold))
                Text(ArrivalsPill.title(count)).font(.system(size: 12, weight: .semibold))
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .background(Capsule().fill(p.mail.opacity(hover ? 1 : 0.92)))
            .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(senders)
        .accessibilityLabel(Text("\(ArrivalsPill.title(count)) mail. \(senders)"))
        .accessibilityHint(Text("Shows them at the top of the list"))
    }
}

// MARK: - Static rendering

private struct StaticRenderingKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// True when rendering to an image: no scroll views and no web views, which `ImageRenderer` cannot draw.
    public var apStaticRendering: Bool {
        get { self[StaticRenderingKey.self] }
        set { self[StaticRenderingKey.self] = newValue }
    }
}

/// Held back as one white block (7 December 2026): its group lines and their opened mail, with hairlines between. A row
/// opened in place (Space) leaves the block as its own card, and the rows on either side close it there.
enum MailHeldBlock {
    static func shapes(_ rows: [MailRow], peekID: String?) -> [String: RowShape.Kind] {
        guard let head = rows.firstIndex(where: { if case .head(.held, _) = $0.kind { true } else { false } }) else { return [:] }
        var runs: [[String]] = [[]]
        for row in rows[(head + 1)...] {
            if case .head = row.kind { break }
            if row.id == peekID { runs.append([]); continue }
            runs[runs.count - 1].append(row.id)
        }
        var out: [String: RowShape.Kind] = [:]
        for run in runs where !run.isEmpty {
            for (k, id) in run.enumerated() {
                out[id] = run.count == 1 ? .solo : k == 0 ? .groupTop : k == run.count - 1 ? .last : .middle
            }
        }
        return out
    }
}
