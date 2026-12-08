// The phone's chrome (UX spec §2.2, plan §5): four tabs (Brief, Mail, Agents, Reading) and the orb, a search-role tab
// that iOS 26 detaches into its own glass circle and morphs into a field. The tab bar minimises on scroll; the bottom
// accessory shows a waiting or running agent and exists only then. Each tab is a navigation stack whose root sits on the
// ambient sky; the sync pill is the navigation bar's one trailing item. The system gives all of these their glass.
//
// Each screen's content is plain stacks; scrolling, bars and the sky are added here, so the screens also render alone
// (snapshot tests, previews). The first run shows WelcomeScreen once.

import SwiftUI
import CounterphaseMobileCore

public struct CompanionRootView: View {
    @Bindable var model: CompanionModel
    @AppStorage("companion.welcomed") private var welcomed = false
    @Environment(\.colorScheme) private var scheme

    public init(model: CompanionModel) { self.model = model }

    public var body: some View {
        Group {
            if welcomed {
                tabs
            } else {
                WelcomeScreen { withAnimation(.smooth(duration: 0.35)) { welcomed = true } }
            }
        }
        .companionTheme()
        .feelPulses(model.pulse)
        .task { await model.today.start() }
    }

    private var tabs: some View {
        TabView(selection: $model.tab) {
            Tab("Brief", systemImage: "sun.max", value: CompanionModel.Tab.brief) {
                TabRoot(model: model, title: "Brief") { BriefScreen(model: model) }
            }
            Tab("Mail", systemImage: "tray", value: CompanionModel.Tab.mail) {
                TabRoot(model: model, title: "Mail", sort: true) { MailScreen(model: model) }
                    .badgeProminence(.decreased)
            }
            .badge(model.lane(.needsYou).count)
            Tab("Agents", systemImage: "person.2", value: CompanionModel.Tab.agents) {
                TabRoot(model: model, title: "Agents") { AgentsScreen(model: model) }
                    .badgeProminence(.decreased)
            }
            .badge(model.waitingCount)
            Tab("Reading", systemImage: "book", value: CompanionModel.Tab.reading) {
                TabRoot(model: model, title: "Reading") { ReadingScreen(model: model) }
            }
            Tab("Ask", systemImage: "sparkles", value: CompanionModel.Tab.ask, role: .search) {
                AskRoot(model: model)
            }
        }
        .badgeProminence(.decreased)        // counts, never red
        .tint(tint)
        .modifier(ChromeModifier(model: model))
    }

    /// The selected tab takes its section's colour.
    private var tint: Color {
        let p = CompanionPalette.forScheme(scheme)
        return switch model.tab {
        case .brief: p.today
        case .mail: p.mail
        case .agents: p.agents
        case .reading: p.world
        case .ask: p.voice
        }
    }
}

/// The iOS 26 tab bar behaviour and the bottom accessory. `tabViewBottomAccessory(isEnabled:)` is iOS 26.1; on 26.0 the
/// modifier is attached only while there is an agent, so an empty accessory never leaves a gap (amendment 8).
struct ChromeModifier: ViewModifier {
    let model: CompanionModel

    func body(content: Content) -> some View {
        #if os(iOS)
        let minimising = content.tabBarMinimizeBehavior(.onScrollDown)
        if #available(iOS 26.1, *) {
            minimising.tabViewBottomAccessory(isEnabled: model.liveAgent != nil) { AgentAccessory(model: model) }
        } else if model.liveAgent != nil {
            minimising.tabViewBottomAccessory { AgentAccessory(model: model) }
        } else {
            minimising
        }
        #else
        content
        #endif
    }
}

/// A tab's root: a navigation stack, the content scrolling over the sky, the sync pill, and the Undo capsule.
struct TabRoot<Content: View>: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel
    let title: String
    var sort = false
    @ViewBuilder var content: Content
    @State private var atTop = true
    @State private var sorting = false
    @Namespace private var zoom

    var body: some View {
        NavigationStack {
            ScrollView {
                content
            }
            .onScrollGeometryChange(for: Bool.self) { g in g.contentOffset.y + g.contentInsets.top < 24 } action: { _, top in
                atTop = top
            }
            .refreshable { await model.today.reload() }
            .scrollEdgeEffectStyleIfAvailable()
            .ambientBackground(bloom: bloomColor, atTop: atTop, now: { model.now() }, zone: model.calendar.timeZone)
            .navigationTitle(title)
            .hiddenInlineTitle()
            .toolbar {
                if sort, model.queue.count > 0 {
                    ToolbarItem(placement: .topBarLeadingIfAvailable) {
                        Button { sorting = true } label: {
                            Label("Sort \(model.queue.count)", systemImage: "rectangle.stack").labelStyle(.titleAndIcon)
                        }
                        .prominentGlassButton(p.mail)
                        .matchedTransitionSourceIfAvailable(id: "sort", in: zoom)
                    }
                }
                ToolbarItem(placement: .primaryAction) { SyncPill(model: model) }
            }
            .safeAreaInset(edge: .bottom) { undo }
            .sheet(isPresented: $sorting) {
                SortSheet(model: model)
                    .zoomTransitionIfAvailable(id: "sort", in: zoom)
                    .companionTheme()
            }
        }
    }

    @ViewBuilder
    private var undo: some View {
        if let w = model.undoWindow {
            UndoCapsule(window: w) { model.undoLast() }
                .padding(.bottom, 8)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    private var bloomColor: Color? {
        model.bloom.map { b in
            switch b {
            case .agents: p.agents
            case .mail: p.mail
            case .today: p.today
            }
        }
    }
}

/// The orb's tab: a navigation stack with the search field (iOS 26 puts it at the bottom, morphed from the orb) and the
/// outcome capsule above it.
struct AskRoot: View {
    @Environment(\.companionPalette) private var p
    @Bindable var model: CompanionModel

    var body: some View {
        NavigationStack {
            ScrollView { AskScreen(model: model) }
                .scrollDismissesKeyboard(.interactively)
                .ambientBackground(bloom: nil, now: { model.now() }, zone: model.calendar.timeZone)
                .navigationTitle("Ask")
                .hiddenInlineTitle()
                .toolbar { ToolbarItem(placement: .primaryAction) { SyncPill(model: model) } }
                .safeAreaInset(edge: .bottom) {
                    VStack(spacing: 0) {
                        AskOutcomeBar(model: model)
                        if let w = model.undoWindow {
                            UndoCapsule(window: w) { model.undoLast() }.padding(.bottom, 8)
                        }
                    }
                    .animation(.smooth(duration: 0.25), value: model.query.isEmpty)
                }
        }
        .searchable(text: $model.query, prompt: "Ask, add or hand off")
        .onChange(of: model.query) { model.queryChanged() }
        .onSubmit(of: .search) { model.submit() }
    }
}

/// A screen's title, large, on the sky, with one line under it (the Brief has its own, BriefHeader).
struct ScreenHeader: View {
    @Environment(\.companionPalette) private var p
    let title: String
    let line: String
    let model: CompanionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if model.mode == .demo { DemoBadge(model: model).padding(.bottom, 8) }
            Text(title).font(CompanionType.hero).foregroundStyle(p.ink).accessibilityAddTraits(.isHeader)
            if !line.isEmpty {
                Text(line).font(CompanionType.headline).foregroundStyle(p.dim)
                    .contentTransition(.numericText())
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.top, 12)
    }
}

/// A screen in a scroll view on the palette's background (previews; the tabs use TabRoot).
public struct CompanionPage<Content: View>: View {
    @Environment(\.companionPalette) private var p
    let content: Content

    public init(@ViewBuilder content: () -> Content) { self.content = content() }

    public var body: some View {
        ScrollView { content }
            .background(p.background.ignoresSafeArea())
    }
}

// MARK: - iOS-only modifiers, as no-ops elsewhere

extension View {
    /// The large greeting is in the content, on the sky; the bar keeps only its trailing items. The title stays for
    /// VoiceOver and the tab's back button.
    @ViewBuilder
    func hiddenInlineTitle() -> some View {
        #if os(iOS)
        self.navigationBarTitleDisplayMode(.inline).toolbar(removing: .title)
        #else
        self
        #endif
    }

    /// Content blurs softly as it passes under the navigation bar.
    @ViewBuilder
    func scrollEdgeEffectStyleIfAvailable() -> some View {
        #if os(iOS)
        self.scrollEdgeEffectStyle(.soft, for: .top)
        #else
        self
        #endif
    }

    @ViewBuilder
    func matchedTransitionSourceIfAvailable(id: String, in ns: Namespace.ID) -> some View {
        #if os(iOS)
        self.matchedTransitionSource(id: id, in: ns)
        #else
        self
        #endif
    }

    @ViewBuilder
    func zoomTransitionIfAvailable(id: String, in ns: Namespace.ID) -> some View {
        #if os(iOS)
        self.navigationTransition(.zoom(sourceID: id, in: ns))
        #else
        self
        #endif
    }
}

extension ToolbarItemPlacement {
    static var topBarLeadingIfAvailable: ToolbarItemPlacement {
        #if os(iOS)
        .topBarLeading
        #else
        .navigation
        #endif
    }
}

#Preview("Brief") {
    CompanionPage { BriefScreen(model: .sample()) }.companionTheme()
}

#Preview("App") {
    CompanionRootView(model: .sample())
}
