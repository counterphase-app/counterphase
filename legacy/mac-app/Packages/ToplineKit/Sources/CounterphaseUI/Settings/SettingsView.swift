// The Settings window: a coloured list of the seven panes on the left, the pane on the right as cards.

import SwiftUI
import AppKit
import UniformTypeIdentifiers
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

public struct CounterphaseSettingsView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.settingsLayoutProbe) private var layoutProbe
    @Bindable var model: SettingsModel

    /// The smallest window: the sidebar and a pane of about 600 points, with nothing cut off.
    public static let minimumSize = CGSize(width: 860, height: 620)
    /// The size it opens at: tall enough for the whole pane list at the normal text size (about 740 points), and
    /// inside a 13-inch laptop's screen (1470 × 956, about 870 points under the menu bar and title bar).
    public static let idealSize = CGSize(width: 1040, height: 780)
    /// Panes stay readable in a wide window: their column stops here and sits in the middle.
    public static let readableWidth: CGFloat = 720
    /// The narrowest the pane list gets.
    static let sidebarMinimumWidth: CGFloat = 210
    /// Around a title in the list: the list's padding (12 each side), the row's (8 each side), the icon (26) and the gap
    /// after it (10), and a few points so rounding never truncates.
    static let sidebarChrome: CGFloat = 12 * 2 + 8 * 2 + 26 + 10 + 6

    /// Wide enough for the longest pane title at `scale` on one line, never narrower than the minimum (3 December 2026:
    /// "What you've taught" was cut to "What you've taug…" in a fixed 210-point column).
    static func sidebarWidth(scale: CGFloat = APType.scale) -> CGFloat {
        let font = NSFont.systemFont(ofSize: 14 * scale)   // APType.menu
        let longest = SettingsPane.sidebarPanes.map { ($0.title as NSString).size(withAttributes: [.font: font]).width }.max() ?? 0
        return max(sidebarMinimumWidth, (longest + sidebarChrome).rounded(.up))
    }

    /// The detail column's laid-out width; before the first layout, the ideal window less the sidebar.
    @State private var detailWidth: CGFloat = idealSize.width - sidebarWidth() - 1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Settings search (SettingsIndex.swift): while it holds text, the sidebar lists matching settings instead of panes.
    @State private var query = ""
    /// The selected result, in drawn order; the best hit as you type.
    @State private var selected = 0
    @FocusState private var searchFocused: Bool

    /// The hits in the order the sidebar draws them (grouped by pane), so ↑ ↓ follow the list.
    private var results: [SettingsSearchHit] { SettingsIndex.drawnOrder(SettingsIndex.search(query)) }

    /// The pane's width in a column: the column less 24 points each side, never wider than the readable width.
    static func paneWidth(column: CGFloat) -> CGFloat { max(0, min(readableWidth, column - 48)) }

    public init(model: SettingsModel) { self.model = model }

    public var body: some View {
        HStack(spacing: 0) {
            sidebar
            Rectangle().fill(p.line).frame(width: 1)
            VStack(spacing: 0) {
                // The pane takes the scroll view's width, never its own: a vertical scroll view proposes its width,
                // so rows wrap or truncate instead of widening the window (2 December 2026, the clipped Settings).
                // In the live window a row whose ideal width is wider than the window (a menu, a fixed-size pill) could
                // still widen the scroll content past the window and cut both edges (2 December 2026). So the pane gets
                // an explicit width: the measured column, less its padding, capped at the readable width.
                ScrollViewReader { proxy in
                    GuidedScroll {
                        VStack(alignment: .leading, spacing: 16) {
                            pane
                        }
                        .environment(\.openSettingsPane, { [model] next in model.pane = next })
                        .environment(\.settingsFocus, model.focus)
                        .environment(\.settingsFocusTint, model.pane.sidebarPane.tint(p))
                        .frame(width: Self.paneWidth(column: detailWidth), alignment: .leading)
                        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { layoutProbe?("pane", $0) }
                        .padding(24)
                        .frame(maxWidth: .infinity)
                    }
                    .onAppear {
                        if model.pane != model.pane.sidebarPane {
                            proxy.scrollTo("section.\(model.pane.rawValue)", anchor: .top)
                        }
                        if let f = model.focus { scroll(proxy, to: f) } else { searchFocused = true }
                    }
                    .onChange(of: model.focus) { _, f in if let f { scroll(proxy, to: f) } }
                    .onChange(of: model.pane) { _, next in
                        if next != next.sidebarPane {
                            proxy.scrollTo("section.\(next.rawValue)", anchor: .top)
                        }
                    }
                }
                .frame(minWidth: 0, maxWidth: .infinity)
                if let n = model.notice {
                    HStack(spacing: 8) {
                        WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 14, height: 14)
                        Text(n).font(.system(size: 12.5)).foregroundStyle(p.text)
                        Spacer()
                    }
                    .padding(.horizontal, 24).padding(.vertical, 10)
                    .background(p.voiceBackground)
                    .overlay(alignment: .top) { Rectangle().fill(p.voiceLine).frame(height: 1) }
                    .task(id: n) {
                        try? await Task.sleep(for: .seconds(8))
                        if !Task.isCancelled { model.dismissNotice(n) }
                    }
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { w in
                detailWidth = w
                layoutProbe?("detail", w)
            }
            .background(p.background)
        }
        // Laid-out widths, for the layout tests: content wider than the window loses both edges; a pane wider than
        // the detail column (less its padding) loses its right edge.
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { layoutProbe?("content", $0) }
        .environment(\.apGuidedCompact, true)
        .frame(minWidth: Self.minimumSize.width, idealWidth: Self.idealSize.width, maxWidth: .infinity,
               minHeight: Self.minimumSize.height, idealHeight: Self.idealSize.height, maxHeight: .infinity)
        // "Add an agent…": one sheet on Settings, whichever pane is showing (it also opens from the Agents page).
        .sheet(isPresented: Binding(get: { model.agentsState.adding != nil }, set: { if !$0 { model.cancelAddingAgent() } })) {
            AddAgentSheet(model: model, tint: SettingsPane.agents.tint(p)).counterphaseTheme()
        }
        .navigationTitle(Brand.name + " Settings")
        // ⌘F: the search field, in this window only (⌘F in the main window is unchanged).
        .background {
            Button("Search settings") { searchFocused = true }
                .keyboardShortcut("f", modifiers: .command)
                .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
        }
    }

    /// After a jump: the row's anchor, centred, once the pane (or its opened section or group) is laid out.
    private func scroll(_ proxy: ScrollViewProxy, to focus: SettingsFocus) {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(60))
            guard model.focus == focus else { return }
            if reduceMotion {
                proxy.scrollTo(focus.id, anchor: .center)
            } else {
                withAnimation(.easeInOut(duration: 0.3)) { proxy.scrollTo(focus.id, anchor: .center) }
            }
        }
    }

    private func open(_ hit: SettingsSearchHit) {
        if let i = results.firstIndex(of: hit) { selected = i }
        model.jump(to: hit.entry.id)
    }

    /// A fixed column: icon and title on one line each, never squeezed by the pane. The rows scroll: all seventeen
    /// are about 740 points tall, more than a short window has. Before 3 December 2026 they sat in a plain VStack, and
    /// SwiftUI centres content taller than its frame, so the list rode up under the title bar ("General" behind the
    /// window buttons) and its foot was cut off (Storage out of reach).
    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                WaveMark(bars: p.voice, slash: p.voice).frame(width: 18, height: 18)
                Text("Settings").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
            }
            .padding(.horizontal, 10).padding(.bottom, 10)
            .padding([.horizontal, .top], 12)
            .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).minY }) { layoutProbe?("sidebarTop", $0) }
            sidebarFilter
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 4) {
                    if query.trimmingCharacters(in: .whitespaces).isEmpty {
                        ForEach(SettingsPane.sidebarPanes) { pane in
                            sidebarRow(pane)
                        }
                    } else if results.isEmpty {
                        Text("No matching settings")
                            .font(.system(size: 12.5))
                            .foregroundStyle(p.faint)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                    } else {
                        searchResults
                    }
                }
                .padding(.horizontal, 12).padding(.bottom, 12)
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { layoutProbe?("sidebarList", $0) }
            }
            .scrollIndicators(.automatic)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { layoutProbe?("sidebarViewport", $0) }
        }
        .frame(width: Self.sidebarWidth(), alignment: .topLeading)
        .frame(maxHeight: .infinity, alignment: .top)
        .apSidebarBackground(p.card2)
        .layoutPriority(1)
    }

    private var sidebarFilter: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(p.faint)
            TextField("Search settings", text: $query)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
                .foregroundStyle(p.ink)
                .focused($searchFocused)
                .onChange(of: query) { _, _ in selected = 0 }
                .onSubmit {
                    let list = results
                    if list.indices.contains(selected) { open(list[selected]) }
                }
                .onKeyPress(.downArrow) {
                    let n = results.count
                    guard n > 0 else { return .ignored }
                    selected = min(selected + 1, n - 1)
                    return .handled
                }
                .onKeyPress(.upArrow) {
                    guard !results.isEmpty else { return .ignored }
                    selected = max(selected - 1, 0)
                    return .handled
                }
                .onKeyPress(.escape) {
                    // Clear the query; again, leave the field.
                    if query.isEmpty { searchFocused = false } else { query = "" }
                    return .handled
                }
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 11.5))
                        .foregroundStyle(p.faint)
                }
                .buttonStyle(.plain)
                .help("Clear search")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        .padding(.horizontal, 12)
        .padding(.bottom, 10)
    }

    /// Results grouped by pane: the pane's name, then each setting's title and where it lives (or its note).
    private var searchResults: some View {
        let list = results
        return ForEach(SettingsIndex.grouped(list), id: \.pane) { group in
            HStack(spacing: 6) {
                Image(systemName: group.pane.symbol).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(group.pane.tint(p))
                Text(group.pane.title).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.dim).lineLimit(1)
            }
            .padding(.horizontal, 8).padding(.top, 6)
            ForEach(group.hits) { hit in
                resultRow(hit, on: list.firstIndex(of: hit) == selected, tint: group.pane.tint(p))
            }
        }
    }

    private func resultRow(_ hit: SettingsSearchHit, on: Bool, tint: Color) -> some View {
        Button { open(hit) } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(hit.entry.title).font(.system(size: 13, weight: .medium)).foregroundStyle(on ? p.ink : p.text)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                Text(hit.entry.section.map { "› " + $0.title } ?? hit.entry.note)
                    .font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(on ? tint.opacity(0.14) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(hit.entry.note)
        .accessibilityLabel(Text("\(hit.entry.title), \(hit.entry.place)"))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    private func sidebarRow(_ pane: SettingsPane) -> some View {
        let on = model.pane.sidebarPane == pane
        return Button { model.pane = pane } label: {
            HStack(spacing: 10) {
                Image(systemName: pane.symbol).font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(on ? .white : pane.tint(p))
                    .frame(width: 26, height: 26)
                    .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(on ? pane.tint(p) : pane.tint(p).opacity(0.15)))
                Text(pane.title).font(APType.menu).foregroundStyle(on ? p.ink : p.text)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { layoutProbe?("title.\(pane.rawValue)", $0) }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).padding(.vertical, 5)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(on ? p.selection : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { layoutProbe?("row.\(pane.rawValue)", $0) }
    }

    @ViewBuilder private var pane: some View {
        let active = model.pane.sidebarPane
        let tint = active.tint(p)
        switch active {
        case .general: GeneralPane(model: model, tint: tint)          // Settings/UpdatesSettings.swift
        case .appearance: AppearancePane(model: model, tint: tint)
        case .accounts: AccountsPane(model: model, tint: tint)
        case .models: ModelsPane(model: model, tint: tint)
        case .brief: BriefPane(model: model, tint: tint)
        case .mail: MailPane(model: model, tint: tint)
        case .social: SocialPane(model: model, tint: tint)
        case .favourites: FavouritesPane(model: model, tint: tint)   // Settings/FavouritesPane.swift
        case .agents: AgentsPane(model: model, tint: tint)
        case .taught: TaughtPane(model: model, tint: tint)            // Taught/TaughtPage.swift
        case .privacy: PrivacyPane(model: model, tint: tint)
        case .reading, .tasks, .knowledge, .usage, .upcoming, .you, .storage:
            EmptyView()
        }
    }
}

// MARK: - Accounts: AccountsPane.swift

// MARK: - Models

private struct ModelsPane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @AppStorage(ModelWorkingPhrase.defaultsKey) private var workingPhrases = ModelWorkingPhrase.defaultOn
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedTitle(symbol: "cpu", title: "AI & Usage",
                    subtitle: "The sorting and assistant models, backup routes, voice dictation, and what each model has used. On this Mac is recommended.", tint: tint).settingAnchor("pane.models")
        GuidedHeading("Sorting model", tint: tint).settingAnchor("models.sorting")
        ClassifierChoiceView(draft: $model.classifier, glinerInstalled: model.glinerInstalled || model.glinerChecking, glinerProgress: model.glinerProgress,
                             glinerError: nil, download: model.downloadGLiNER)
        GuidedHeading("Assistant model", tint: p.world).settingAnchor("models.assistant").padding(.top, 6)
        GuidedNote(OmnibarCardCopy.assistantModelNote(for: model.summary))
            .help(OmnibarCardCopy.assistantModelHelp)
        SummaryChoiceView(draft: $model.summary, servers: model.servers, appleAvailable: model.appleAvailable, detecting: model.detecting,
                          onDevice: model.services.onDevice) {
            Task { await model.detectServers() }
        }
        if let setup = model.services.onDevice { OnDevicePanel(setup: setup, route: model.savedSummary?.route) }
        BackupModelsView(draft: $model.fallback, primaryHosted: model.summary.place == .withAPIKey, appleAvailable: model.appleAvailable,
                         builtIn: builtIn, status: model.fallbackStatus, tint: p.world)
            .onAppear { model.refreshFallbackStatus() }
            .onReceive(NotificationCenter.default.publisher(for: ModelHealth.didChange).receive(on: DispatchQueue.main)) { _ in
                model.refreshFallbackStatus()
            }
        HStack(spacing: 12) {
            PrimaryButton(title: "Save", tint: tint, enabled: model.modelsDirty && model.modelsMissing == nil) { model.saveModels() }
            if model.modelsDirty { QuietButton(title: "Undo changes") { model.revertModels() } }
            if let m = model.modelsMissing { GuidedNote(m) }
            Spacer()
            if model.glinerInstalled { QuietButton(title: "Remove the downloaded sorting model") { model.removeGLiNER() } }
        }
        GuidedCard {
            GuidedSwitchRow("Playful waiting notes", on: $workingPhrases)
                .settingAnchor("models.workingPhrases")
                .help("While you wait on a model you asked, a quiet line beside the dots says where it runs: “Putting the kettle on” on this Mac, “Waiting for it to pick up” for a hosted model. Hover it for the model's name.")
            GuidedNote("A short line beside the working dots says whether your Mac or a hosted model is doing the thinking. Off keeps just the dots.")
        }
        GuidedHeading("Voice dictation", tint: p.voice).padding(.top, 6).settingAnchor("section.dictation")
        VoiceDictationSettingsCard(tint: p.voice)
        LocalModelMemoryCard(tint: tint).settingAnchor("models.modelMemory")
        GuidedHeading("Usage", tint: tint).padding(.top, 6).settingAnchor("section.usage")
        UsagePane(model: model, tint: tint, embedded: true)
        DisclosureGroup("Advanced: Compare models", isExpanded: model.revealBinding("models.compare")) {
            VStack(alignment: .leading, spacing: 12) {
                if let session = model.services.compare { RerunCompareView(session: session, tint: p.voice) }
                ComparePane(model: model, tint: p.voice)
            }
            .padding(.top, 8)
        }
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(p.dim)
        .padding(.top, 10)
        .settingAnchor("models.compare")
        .task {
            guard !staticRendering else { return }
            await model.detectServers()
            await model.loadCompare()
        }
    }

    /// The built-in model as the on-device panel knows it; not offered when there is no panel or MLX cannot run.
    private var builtIn: BackupModelsLayout.BuiltIn {
        guard let setup = model.services.onDevice, setup.builtInSupported else { return .hidden }
        return setup.builtInReady ? .ready : .notDownloaded
    }
}

private struct ComparePane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    private func metric(_ value: String, _ label: String, _ c: Color) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(value).font(.system(size: 16, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit()
            Text(label).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(c.opacity(0.25), lineWidth: 1))
    }

    var body: some View {
        GuidedCard {
            GuidedNote("A second sorting model can label the same mail quietly; its answers never reach the screen. Below, each one is measured against what you actually did: replied, pinned, opened, or taught.")
            HStack(spacing: 8) {
                Text("Compare with").font(.system(size: 13)).foregroundStyle(p.dim).fixedSize()
                ChipPicker(options: [(ClassifierSetting.Choice?.none, "Nothing")] + ClassifierSetting.Choice.allCases
                            .filter { $0 != model.classifier.primary }.map { (Optional($0), $0.title) },
                           selection: Binding(get: { model.classifier.shadow }, set: { model.classifier.shadow = $0; model.classifier.shadowConsentTicked = false }),
                           tint: tint)
            }
            if let statement = model.classifier.shadowStatement {
                ConsentBox(statement: statement, detail: "For the comparison only; the screen keeps using your sorting model.",
                           ticked: $model.classifier.shadowConsentTicked)
            }
            if model.compare.isEmpty {
                GuidedNote("No labelled mail yet. Numbers appear after the next sync.")
            } else {
                ForEach(model.compare) { r in
                    let c = r.shadow ? p.voice : p.agents
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Circle().fill(c).frame(width: 8, height: 8)
                            Text(r.classifier).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                            CategoryChip(r.shadow ? "comparison" : "in use", hue: r.shadow ? .violet : .blue)
                            Spacer()
                            Text(r.isLocal ? "On this Mac · free" : "Hosted · cost not metered yet").font(.system(size: 12)).foregroundStyle(p.faint)
                        }
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 118), spacing: 8, alignment: .leading)], alignment: .leading, spacing: 8) {
                            metric("\(r.labelled)", "labelled", c)
                            metric(r.replied == 0 ? "—" : "\(r.repliedCaught) of \(r.replied)", "replies caught", c)
                            metric(r.surfacedEngaged.map { "\($0)%" } ?? "—", "engaged it flagged", c)
                            metric(r.flaggedIgnored.map { "\($0)%" } ?? "—", "ignored it flagged", c)
                            metric(String(format: "%.1f", r.flaggedPerDay), "flagged a day", c)
                            metric(r.medianLatencyMs.map { "\($0) ms" } ?? "—", "median time", c)
                            metric("\(r.abstentions)", "abstained", c)
                        }
                    }
                    .padding(12)
                    .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(c.opacity(p.isDark ? 0.08 : 0.05)))
                }
                GuidedNote("Replies caught: mail you replied to that it flagged as needing you. Ignored it flagged: mail older than two days you never touched that it flagged anyway; lower is better there.")
            }
        }
    }
}

// MARK: - Mail

private struct MailPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedTitle(symbol: "envelope", title: "Mail", subtitle: "How your clicks reach the mailbox.", tint: tint).settingAnchor("pane.mail")
        CalmnessSettingCard(title: "How much Mail shows up front", key: FeedCalmness.mailKey, isMail: true, tint: tint).settingAnchor("mail.calmness")
        MailListSettingsCard(model: model, tint: tint).settingAnchor("mail.listDays")          // Settings/RetentionSettings.swift
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Mark read when I open a mail").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote(model.mail.markReadOnOpen
                               ? "Opening a mail marks it read on the server, checked and undoable with Z."
                               : "Opening a mail changes nothing on the server; press M to mark it read.")
                }
                Spacer()
                GuidedSwitch("Mark read when I open a mail", on: $model.mail.markReadOnOpen)
            }
        }
        .settingAnchor("mail.markReadOnOpen")
        GuidedCard {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Remote images").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                            .help("Pictures in newsletters and designed mail live on the sender's servers")
                        GuidedNote(!model.mail.remoteImagesChosen
                                   ? "Pictures wait until you choose here or in a mail: loading them tells senders when you open a mail. Load automatically keeps it to https, no cookies or referrer."
                                   : model.mail.remoteImages == .load
                                   ? "Pictures load when a mail opens, here and in Focus: https only, no cookies or referrer, tracking pixels left out. Senders can tell a mail was opened."
                                   : "Pictures wait until you click Load, or Always for this sender. Senders cannot tell you opened a mail until then.")
                    }
                    Spacer()
                    GuidedMenu(value: model.mail.remoteImagesChosen ? model.mail.remoteImages.label : "Not chosen yet",
                               options: RemoteImageMode.allCases.map(\.label), tint: tint) { picked in
                        if let mode = RemoteImageMode.allCases.first(where: { $0.label == picked }) {
                            model.mail.remoteImages = mode
                            model.mail.remoteImagesChosen = true
                        }
                    }
                }
                if !model.imageSenders.senders.isEmpty {
                    HStack {
                        GuidedNote(model.imageSenders.senders.count == 1
                                   ? "Always loads pictures from \(model.imageSenders.senders[0])."
                                   : "Always loads pictures from \(model.imageSenders.senders.count) senders.")
                            .help(model.imageSenders.senders.joined(separator: "\n"))
                        Spacer()
                        Button("Forget") { model.forgetImageSenders() }
                            .help("With Ask first, these senders' pictures wait for Load again")
                    }
                }
            }
        }
        .settingAnchor("mail.remoteImages")
        GuidedCard {
            VStack(alignment: .leading, spacing: 8) {
                Text("How you write").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    .help("Counterphase drafts only the middle of a reply; these go around it, on this Mac")
                writeRow("Greeting", text: $model.mail.greeting, prompt: ReplyFrame.defaultGreeting,
                         help: "{first} becomes the sender's first name. Left out in a same-day exchange")
                writeRow("Closing", text: $model.mail.closing, prompt: ReplyFrame.defaultClosing,
                         help: "The line before your name. Left out in a same-day exchange")
                writeRow("Signature", text: $model.mail.signature, prompt: "None",
                         help: "Added once below every reply you send or save, after \"-- \"").settingAnchor("mail.signature")
                writeRow("Instructions", text: $model.mail.replyInstructions, prompt: "Short and warm. Never offer a call.",
                         help: "How drafted replies should read. Sent with each draft to your assistant model; wins over the style Counterphase learns").settingAnchor("mail.replyInstructions")
                Divider().padding(.vertical, 2)
                HStack(spacing: 10) {
                    Text("Font").font(.system(size: 13.5)).foregroundStyle(p.text).frame(width: 78, alignment: .leading)
                    GuidedMenu(value: model.mail.composeFont.title,
                               options: ComposeFontChoice.allCases.map(\.title), tint: tint) { picked in
                        if let f = ComposeFontChoice.titled(picked) { model.mail.composeFont = f }
                    }
                    Spacer(minLength: 8)
                    Text("Size").font(.system(size: 13.5)).foregroundStyle(p.text)
                    GuidedMenu(value: ComposeFontSize.label(model.mail.composeFontSize),
                               options: ComposeFontSize.choices.map(ComposeFontSize.label), tint: tint) { picked in
                        if let n = ComposeFontSize.size(fromLabel: picked) { model.mail.composeFontSize = n }
                    }
                }
                .help("Default font and size used when writing replies and new emails.").settingAnchor("mail.composeFont")
                Text("The quick brown fox jumps over the lazy dog.")
                    .font(model.mail.composeFont.swiftUIFont(size: CGFloat(model.mail.composeFontSize)))
                    .foregroundStyle(p.dim)
                    .padding(.leading, 88)
                    .padding(.vertical, 2)
                GuidedNote("Drafted replies use these. A greeting or closing you set here wins over the one Counterphase learns from your replies.")
            }
        }
        .settingAnchor("mail.howYouWrite")
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Undo send").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("Send waits this long before the reply leaves, so Undo can stop it. Send immediately has no Undo. Once sent, it cannot be recalled.")
                }
                Spacer()
                GuidedMenu(value: UndoSendDelay.label(model.mail.undoSendSeconds),
                           options: UndoSendDelay.choices.map(UndoSendDelay.label), tint: tint) { picked in
                    if let n = UndoSendDelay.seconds(fromLabel: picked) { model.mail.undoSendSeconds = n }
                }
            }
        }
        .settingAnchor("mail.undoSend")
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("The checkmark on a row in Mail, shown on hover and on the selected mail. Delete moves the mail to your Trash; Z undoes either.")
                }
                Spacer()
                GuidedMenu(value: model.mail.checkmark.title, options: MailCheckmark.allCases.map(\.title), tint: tint) { picked in
                    if let c = MailCheckmark.titled(picked) { model.mail.checkmark = c }
                }
            }
        }
        .settingAnchor("mail.checkmark")
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Ask before archiving a section").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote(model.mail.confirmBulkArchive
                               ? "Pressing E on a Held back section asks to confirm before archiving the whole group."
                               : "Pressing E on a Held back section archives the whole group at once; Z undoes it.")
                }
                Spacer()
                GuidedSwitch("Ask before archiving a section", on: $model.mail.confirmBulkArchive)
            }
        }
        .settingAnchor("mail.confirmBulkArchive")
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Archive after I reply").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote(model.mail.archiveAfterReply
                               ? "Sending a reply also archives the thread on your mail server."
                               : "Replied mail moves to Earlier while staying in your server inbox. Use Send & archive (⇧⌘↩) when you want to archive too.")
                }
                Spacer()
                GuidedSwitch("Archive after I reply", on: $model.mail.archiveAfterReply)
            }
        }
        .settingAnchor("mail.archiveAfterReply")
        GuidedCard {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("Languages I read").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    Spacer()
                    TextField("en", text: $model.favouriteLanguages)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 140)
                }
                GuidedNote("Mail in any other language offers Translate, done on this Mac by Apple's Translation. Use language codes, such as en, fr, de.")
            }
        }
        .settingAnchor("mail.languages")
        ForEach(model.accounts) { a in
            GuidedCard {
                GuidedHeading(a.username, tint: tint)
                if a.provider == .gmail {
                    folderRow("Archive", value: "Removes the Inbox label", options: [], set: { _ in })
                } else {
                    folderRow("Archive moves mail to", value: a.folder(.archive)?.name ?? "Not set", options: options(a, role: .archive)) {
                        model.setArchiveFolder($0, account: a.id)
                    }
                }
                folderRow("Reply drafts are saved to", value: a.folder(.drafts)?.name ?? "Not set", options: options(a, role: .drafts)) {
                    model.setDraftsFolder($0, account: a.id)
                }
            }
        }
        if model.accounts.isEmpty { GuidedNote("Add an account to choose its folders.") }
    }

    private func writeRow(_ label: String, text: Binding<String>, prompt: String, help: String) -> some View {
        HStack(spacing: 10) {
            Text(label).font(.system(size: 13.5)).foregroundStyle(p.text).frame(width: 78, alignment: .leading)
            TextField(prompt, text: text, axis: .vertical).lineLimit(1...4).textFieldStyle(.roundedBorder)
        }
        .help(help)
    }

    /// Copies left behind by archives that failed before the 2 December fix. Checking reads only; removing is a click.
    @ViewBuilder private func strayRow(_ a: MailAccount) -> some View {
        let state = model.strays[a.id]
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("Copies left by failed archives").font(.system(size: 13.5)).foregroundStyle(p.text)
                .help("An archive that could not be confirmed kept the original in the inbox, but its copy may have stayed in the archive. Checking only reads the mailbox.")
            Spacer()
            switch state {
            case .checking: GuidedNote("Checking…")
            case .removing: GuidedNote("Removing…")
            case .found(let r) where r.copies > 0:
                PillButton("Remove \(r.copies) \(r.copies == 1 ? "copy" : "copies")", primary: tint, compact: true) {
                    Task { await model.removeStrays(a.id) }
                }
                .help("Removes only those copies, each checked first. The originals stay in the inbox; archive them again if you like.")
            default:
                PillButton("Check", compact: true) { Task { await model.checkStrays(a.id) } }
            }
        }
        switch state {
        case .found(let r): GuidedNote(r.summary)
        case .done(let line): GuidedNote(line)
        case .failed(let why): GuidedNote(why + ".", color: p.overdue)
        default: EmptyView()
        }
    }

    private func options(_ a: MailAccount, role: FolderRole) -> [String] {
        var names = a.folders.filter { role == .drafts ? $0.role == .drafts : ($0.role == .archive) }.map(\.name)
        for n in model.serverFolders[a.id] ?? [] where !names.contains(n) && n.uppercased() != "INBOX" { names.append(n) }
        return names
    }

    private func folderRow(_ label: String, value: String, options: [String], set: @escaping (String) -> Void) -> some View {
        HStack {
            Text(label).font(.system(size: 13.5)).foregroundStyle(p.text)
            Spacer()
            GuidedMenu(value: value, options: options, tint: tint, select: set)
        }
    }
}

/// A drop-down of names; drawn as its label in screenshots.
struct GuidedMenu: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var value: String
    var options: [String]
    var tint: Color
    var select: (String) -> Void

    var body: some View {
        let label = HStack(spacing: 6) {
            Text(value).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink)
            if !options.isEmpty { Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint) }
        }
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(Capsule().fill(p.card2))
        .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
        if staticRendering || options.isEmpty {
            label
        } else {
            Menu {
                ForEach(options, id: \.self) { n in Button(n) { select(n) } }
            } label: { label }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
        }
    }
}

// MARK: - Brief

private struct BriefPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedTitle(symbol: "waveform", title: "Brief & Agenda",
                    subtitle: "What joins Today, the greeting, weather, travel times, quick add, and holidays.", tint: tint).settingAnchor("pane.brief")
        OnTheBriefCard(model: model, tint: tint).settingAnchor("brief.onTheBrief")
        GreetingSettingsCard(model: model, tint: tint).settingAnchor("brief.greeting")
        CalmnessSettingCard(title: "How much the Brief shows", key: FeedCalmness.briefKey, isMail: false, tint: tint).settingAnchor("brief.calmness")
        GuidedCard(tint: model.brief.weatherOn ? ConsentBox.warm : nil) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Weather").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("Off unless you switch it on. The place name goes to Open-Meteo about once an hour; nothing else.")
                }
                Spacer()
                GuidedSwitch("Weather", tint: ConsentBox.warm, on: $model.brief.weatherOn)
            }
            if model.brief.weatherOn {
                GuidedField(label: "Place", placeholder: "Your town", text: $model.brief.weatherPlace, width: 280)
            }
        }
        .settingAnchor("brief.weather")
        TravelSettingsCard(model: model, tint: tint).settingAnchor("brief.travel")
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Side panel open at launch").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("Parcels, notes, the focus timer, sound and bonsai, on every tab. ] shows or hides it any time; Appearance chooses its sections.")
                }
                Spacer()
                GuidedSwitch("Side panel open at launch", on: $model.brief.sidePanel)
            }
        }
        .settingAnchor("brief.sidePanelAtLaunch")
        GuidedHeading("Agenda", tint: SettingsPane.upcoming.tint(p)).padding(.top, 6).settingAnchor("section.upcoming")
        UpcomingSettingsPane(model: model, tint: SettingsPane.upcoming.tint(p), embedded: true)
    }
}

extension WorldClockPreference {
    /// "New York" → "America/New_York", from the system's time zone names.
    public static func guessZone(_ city: String) -> String? {
        let key = city.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: " ", with: "_").lowercased()
        guard key.count >= 3 else { return nil }
        return TimeZone.knownTimeZoneIdentifiers.first { $0.lowercased().hasSuffix("/" + key) }
    }
}

// MARK: - You

struct YouPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    var embedded = false
    @State private var sitesText = ""

    var body: some View {
        if !embedded {
            GuidedTitle(symbol: "heart", title: "You",
                        subtitle: "A few facts so summaries can say why a mail matters to you. They stay on this Mac unless your assistant model is in the cloud.",
                        tint: tint)
        }
        GuidedCard {
            GuidedField(label: "Your name", placeholder: "First and last name", text: $model.ownerName, width: 250).settingAnchor("taught.name")
                .apHelp("The Brief greets you by your first name")
            GuidedLines(label: "About you, one fact per line", placeholder: "I have two children at Riverside School", lines: $model.context.about).settingAnchor("taught.about")
            GuidedLines(label: "Names that matter (family, close colleagues), one per line", placeholder: "Ana\nBen", lines: $model.context.names, height: 50)
            GuidedLines(label: "Interests, one per line", placeholder: "gardening\nlocal history", lines: $model.context.interests, height: 50).settingAnchor("taught.interests")
            GuidedField(label: "Your sites", placeholder: "yourname.com, blog.example.org", text: $sitesText).settingAnchor("taught.sites")
                .apHelp("Your own blog or website, separated by commas. Posts from these sites are written as yours (\u{201C}You wrote…\u{201D}), even when the feed leaves your name off")
                .onAppear { sitesText = model.context.sites.joined(separator: ", ") }
                .onChange(of: sitesText) { _, text in model.context.sites = OwnContent.sites(from: text) }
            HStack { PillButton("Save", primary: tint) { model.saveYou() }; Spacer() }
        }
        // Favourite people and Favourite writers moved to their own pane (Settings/FavouritesPane.swift, 9 December 2026).
        // What Counterphase knows: rules, lists, interests and silences (Knowledge/KnownPage.swift).
        KnownPageSection(store: model.store, tint: tint, changed: { [model] in model.services.profileChanged() },
                         forgetWriter: { [model] match in model.setWriter(match, on: false) })
    }

    private func choose() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.directoryURL = PrototypeImport.defaultFolder
        panel.prompt = "Import"
        FilePanels.present(panel) { url in if let url { model.importPrototype(from: url) } }
    }
}

// MARK: - Privacy and data

private struct PrivacyPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var confirmWipe = false

    var body: some View {
        GuidedTitle(symbol: "lock.shield", title: "Privacy & Storage",
                    subtitle: "What leaves this Mac, what stays local, storage caches, and your data to export or delete.", tint: tint).settingAnchor("pane.privacy")
        ForEach(PrivacyReport.grouped(model.privacyLines)) { group in
            GuidedCard {
                GuidedHeading(group.title, tint: color(group.kind))
                GuidedNote(group.subtitle)
                if group.lines.isEmpty {
                    HStack(spacing: 8) {
                        Circle().fill(color(.stays)).frame(width: 9, height: 9)
                        Text("Nothing leaves this Mac for third-party services.")
                            .font(.system(size: 13)).foregroundStyle(p.text)
                    }
                } else {
                    ForEach(group.lines) { line in
                        HStack(alignment: .top, spacing: 10) {
                            Circle().fill(color(line.kind)).frame(width: 9, height: 9).padding(.top, 5)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(line.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                                GuidedNote(line.detail)
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
            }
        }
        GuidedHeading("Storage on this Mac", tint: tint).padding(.top, 6).settingAnchor("section.storage")
        StoragePane(model: model, tint: tint, embedded: true)
        GuidedCard {
            GuidedHeading("Your data", tint: tint)
            HStack(spacing: 12) {
                PillButton("Export…", primary: tint) { export() }
                GuidedNote("Settings, favourite writers, what you told it and taught it, and the change log, as JSON. No mail, no passwords.")
            }
            .settingAnchor("privacy.export")
            HStack(spacing: 12) {
                PillButton("Delete all data…", primary: p.overdue) { confirmWipe = true }
                GuidedNote("Deletes everything Counterphase keeps on this Mac: data, passwords and keys, models, caches, temporary files and the agent inbox. Your mailboxes are not touched.")
            }
            .settingAnchor("privacy.deleteAll")
        }
        DisclosureGroup("Everywhere Counterphase can connect (\(NetworkDestinations.all.count))", isExpanded: model.revealBinding("privacy.destinations")) {
            GuidedCard {
                GuidedNote("Every place the app can reach, in use or not. Official: an API, feed or protocol the service offers. Unofficial: a public page or feed read without an agreement.")
                ForEach(NetworkDestinations.all) { d in
                    HStack(alignment: .top, spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.status.label)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(d.status == .unofficial ? ConsentBox.warm : p.dim)
                            if d.optIn { Text("Opt-in").font(.system(size: 11)).foregroundStyle(p.faint) }
                        }
                        .frame(width: 74, alignment: .leading)
                        .fixedSize()
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                            GuidedNote(d.hosts + " · " + d.what)
                            if let a = d.attribution { GuidedNote(a, color: p.faint) }
                        }
                        Spacer(minLength: 0)
                    }
                }
            }
            .padding(.top, 6)
        }
        .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
        .settingAnchor("privacy.destinations")
        DisclosureGroup("Changes made to your mailbox (\(model.writeLog.count))", isExpanded: model.revealBinding("privacy.writeLog")) {
            GuidedCard {
                GuidedNote("Every archive, pin, read mark and draft, with where and whether it was confirmed. No subjects or senders are kept here.")
                if model.writeLog.isEmpty {
                    GuidedNote("None yet.")
                } else {
                    Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
                        GridRow {
                            ForEach(["When", "Account", "Folder", "Change", "Result"], id: \.self) {
                                Text($0).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint)
                            }
                        }
                        ForEach(Array(model.writeLog.suffix(50).reversed().enumerated()), id: \.offset) { _, e in
                            GridRow {
                                Text(Self.when(e.ts))
                                Text(e.account)
                                Text(e.folder).lineLimit(1)
                                Text(e.action)
                                Text(e.result).foregroundStyle(e.result.hasPrefix("failed") ? p.overdue : p.today).lineLimit(1)
                            }
                            .font(.system(size: 12.5)).foregroundStyle(p.text)
                        }
                    }
                }
            }
            .padding(.top, 6)
        }
        .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
        .settingAnchor("privacy.writeLog")
        DisclosureGroup("Security & prompt-injection log (\(model.securityAudit.count))", isExpanded: model.revealBinding("privacy.securityLog")) {
            GuidedCard {
                GuidedNote("Content-free record of flagged items, blocked links and blocked hand-overs. No subjects, senders, bodies or URL paths are kept here.")
                if model.securityAudit.isEmpty {
                    GuidedNote("None yet.")
                } else {
                    Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
                        GridRow {
                            ForEach(["When", "Source", "Score", "Action", "Target"], id: \.self) {
                                Text($0).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint)
                            }
                        }
                        ForEach(Array(model.securityAudit.suffix(50).reversed().enumerated()), id: \.offset) { _, e in
                            GridRow {
                                Text(Self.when(e.ts))
                                Text(e.source.label)
                                Text("\(e.score)").monospacedDigit()
                                Text(e.action.label).lineLimit(1)
                                Text(e.target).lineLimit(1)
                            }
                            .font(.system(size: 12.5)).foregroundStyle(p.text)
                            .apHelp(e.signalSummary)
                        }
                    }
                    HStack {
                        Spacer(minLength: 0)
                        Button("Clear log") { model.clearSecurityAudit() }
                            .buttonStyle(.plain)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(p.dim)
                            .apHelp("Remove all recorded security audit rows")
                    }
                    .padding(.top, 4)
                }
            }
            .padding(.top, 6)
        }
        .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
        .settingAnchor("privacy.securityLog")
        DisclosureGroup("Advanced: Config file (counterphase.toml)", isExpanded: model.revealBinding("privacy.config")) {
            ConfigFileSection(tint: tint)
                .padding(.top, 6)
        }
        .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
        .settingAnchor("privacy.config")
        CompanionSettingsSection(tint: tint)   // developer flag only (Companion/CompanionSettingsSection.swift)
        .confirmationDialog("Delete all of Counterphase's data on this Mac?", isPresented: $confirmWipe) {
            Button("Delete everything", role: .destructive) { Task { await model.wipeAllAsync() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(DataWiper.removes.map { "• " + $0 }.joined(separator: "\n")
                 + "\n\nYour mailboxes, calendars and reminders are not changed. Onboarding starts again.")
        }
    }

    private func color(_ k: PrivacyLine.Kind) -> Color {
        switch k {
        case .stays: p.today
        case .provider: ChipHue.blue.color(p)
        case .leaves: ConsentBox.warm
        }
    }

    static func when(_ ts: Timestamp) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM HH:mm"
        return f.string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }

    private func export() {
        guard let data = try? model.exportData() else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = "Counterphase export.json"
        FilePanels.present(panel) { url in if let url { try? data.write(to: url, options: .atomic) } }
    }
}

private struct SettingsLayoutProbeKey: EnvironmentKey { static let defaultValue: (@MainActor (String, CGFloat) -> Void)? = nil }
extension EnvironmentValues {
    /// Tests only: told the widths the Settings content, detail column and pane take ("content", "detail", "pane"),
    /// so a pane that widens the window or overflows its column is caught; and for the pane list, the top of its
    /// header in the window ("sidebarTop"), the list's and its scroll view's heights ("sidebarList", "sidebarViewport"),
    /// and each title's and row's width ("title.<pane>", "row.<pane>").
    var settingsLayoutProbe: (@MainActor (String, CGFloat) -> Void)? {
        get { self[SettingsLayoutProbeKey.self] }
        set { self[SettingsLayoutProbeKey.self] = newValue }
    }
}
