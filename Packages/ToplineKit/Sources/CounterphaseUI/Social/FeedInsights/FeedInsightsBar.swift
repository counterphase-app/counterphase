// The bar at the top of Feeds (3 December 2026): Trending in your feed (area pills, then three colour-cued topic
// cards and "+N" for up to eight; a click filters the list to that topic, ✕ on hover hides it for three days, More
// context fetches a web note; "Find new" and ↻ in the header, the title's hover says when it was updated), then "Ask about your feed…": one conversation in one chat card,
// folded to the field until used. The turns scroll inside the card at most `chatHeight` tall, so the feed stays in
// view; New chat, Expand (the whole list column, Back returns) and ✕ (Esc) sit in its header. Closing keeps the
// conversation for the session. Asking about one item is on the reader's summary (the Ask line); inside the chat, "Add to chat" brings it in.
// Titles are short; explanations live on hover. A model at work always shows the working dots.

import SwiftUI
import CounterphaseCore

public struct FeedInsightsBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: FeedInsightsModel
    /// Settings → Feeds & Podcasts, the Trending menu's "Hide trending" and Feeds' organise menu (default: shown).
    @AppStorage(FeedTrendingSettings.key) private var showTrending = true
    /// Opens Settings → Feeds (web search) or Models; nil hides the button.
    var openSettings: (() -> Void)?
    /// The item open in the reader, for "Ask about this item".
    var readerItem: FeedChatReaderItem?
    /// How tall the turns may grow inside the card (about 40% of the list column).
    var chatHeight: CGFloat

    public init(model: FeedInsightsModel, openSettings: (() -> Void)? = nil, readerItem: FeedChatReaderItem? = nil, chatHeight: CGFloat = 320) {
        self.model = model; self.openSettings = openSettings; self.readerItem = readerItem; self.chatHeight = chatHeight
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if showTrending, !model.topics.isEmpty || model.naming || model.finding || !model.areas.isEmpty || model.notice != nil { trending }
            if showTrending, case .topic = model.filter, let t = model.selectedTopic { FeedTopicBanner(model: model, topic: t, openSettings: openSettings) }
            if model.chatShowing {
                FeedChatCard(model: model, openSettings: openSettings, readerItem: readerItem, turnsHeight: chatHeight, expanded: false)
                    .transition(.opacity)
            } else {
                // The field is the one bar at the top of Feeds (Ask/OmnibarView.swift); a kept chat is offered here.
                FeedChatHints(model: model, readerItem: readerItem)
            }
        }
        .padding(.top, 4)
        // Leaving Feeds: what was on show has been seen (no "New" dot next time).
        .onDisappear { model.looked() }
    }

    private var trending: some View {
        VStack(alignment: .leading, spacing: 10) {
            FeedTrendsHeader(model: model)
            if !model.areas.isEmpty { FeedAreaPills(model: model) }
            if let notice = model.notice {
                HStack(spacing: 6) {
                    Text(notice).font(APType.meta).foregroundStyle(p.dim)
                    if let openSettings, notice.contains("Settings") { PillButton("Open Settings", compact: true, action: openSettings) }
                    Button { model.clearNotice() } label: { Image(systemName: "xmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.faint) }
                        .buttonStyle(.plain).apHelp("Dismiss this note")
                }
            }
            if let web = model.webTrends {
                HStack(alignment: .top, spacing: 6) {
                    FeedWebNoteView(state: web, openSettings: openSettings)
                    if web != .working {
                        FeedIconButton(symbol: "xmark", help: "Close the web note") { model.closeWebTrends() }
                    }
                }
            }
            if model.expanded {
                FlowRow(spacing: 10) {
                    cards
                    FeedChatChip(title: "Fewer", symbol: "chevron.up", help: "Show \(FeedInsightsModel.collapsedCount) topics") {
                        withAnimation(.easeOut(duration: 0.15)) { model.expanded = false }
                    }
                }
                .padding(.vertical, 2).padding(.horizontal, 1)
            } else if staticRendering {
                row
            } else {
                ScrollView(.horizontal, showsIndicators: false) { row }
            }
        }
    }

    private var row: some View {
        HStack(alignment: .center, spacing: 10) {
            cards
            if model.moreCount > 0 {
                FeedChatChip(title: "+\(model.moreCount)", symbol: "plus",
                             help: "Show \(model.moreCount) more \(model.moreCount == 1 ? "topic" : "topics")") {
                    withAnimation(.easeOut(duration: 0.15)) { model.expanded = true }
                }
            }
        }
        .padding(.vertical, 2).padding(.horizontal, 1)
    }

    @ViewBuilder private var cards: some View {
        ForEach(model.visibleTopics) { t in
            FeedTopicCard(topic: t, selected: model.filter.topicID == t.id, dismiss: { withAnimation(.easeOut(duration: 0.15)) { model.dismiss(t) } }) {
                model.select(t)
            }
            .contextMenu {
                Button("More context") { model.select(t); model.moreContext(t) }
                Button("Hide for 3 days") { model.dismiss(t) }
                Divider()
                Button("Find new topics") { Task { await model.findNew() } }
                Button("Refresh trends") { Task { await model.refreshNow() } }
                Divider()
                Button("Hide trending") { FeedTrendingBar.hide(model) }
            }
        }
    }
}

/// Hiding Trending (0.1.2): the setting goes off and a topic filter it had set is cleared, so the list is whole again.
/// Feeds' organise menu and Settings → Feeds & Podcasts bring it back.
@MainActor enum FeedTrendingBar {
    static func hide(_ model: FeedInsightsModel, defaults: UserDefaults = .standard) {
        if model.filter.isActive { model.clearFilter() }
        FeedTrendingSettings.set(false, defaults)
    }
}

/// "Trending in your feed" (hover: when it was worked out), the working dots, "Find new" and ↻ (its menu also searches
/// the web).
struct FeedTrendsHeader: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: FeedInsightsModel
    @State private var titleHover = false

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "flame.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.world)
                Text("Trending in your feed").font(APType.groupLabel).foregroundStyle(p.ink)
                if titleHover, let line = model.updatedLine() {
                    Text(line).font(APType.meta).foregroundStyle(p.faint).lineLimit(1).transition(.opacity)
                }
            }
            .contentShape(Rectangle())
            .onHover { on in withAnimation(.easeOut(duration: 0.12)) { titleHover = on } }
            .apHelp("Topics several of your sources started writing about in the last day. Click one to see only its stories.")
            if model.naming || model.finding { WorkingDots(tint: p.world) }
            Spacer(minLength: 0)
            FeedChatChip(title: "Find new", symbol: "sparkles",
                         help: "Ask the assistant for up to three emerging topics from the last day, beyond those shown") {
                Task { await model.findNew() }
            }
            .disabled(model.finding)
            if staticRendering {
                Image(systemName: "arrow.clockwise").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim).frame(width: 24, height: 22)
            } else {
                Menu {
                    Button("Refresh trends", systemImage: "arrow.clockwise") { Task { await model.refreshNow() } }
                    Button("Find new topics", systemImage: "sparkles") { Task { await model.findNew() } }
                    Divider()
                    Button("Search the web for trending news on these topics", systemImage: "globe") { model.searchWebTrends() }
                    Divider()
                    Button("Hide trending", systemImage: "eye.slash") { FeedTrendingBar.hide(model) }
                } label: {
                    Image(systemName: "arrow.clockwise").font(.system(size: 11.5, weight: .medium))
                } primaryAction: {
                    Task { await model.refreshNow() }
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.visible)
                .fixedSize()
                .apHelp("Refresh trends")
                .accessibilityLabel(Text("Refresh trends"))
            }
        }
        .frame(minHeight: 24)
    }
}

/// All, then the areas the feed has enough of, busiest first. Choosing one shows that area's own trends.
struct FeedAreaPills: View {
    @Environment(\.apPalette) private var p
    var model: FeedInsightsModel

    var body: some View {
        HStack(spacing: 6) {
            FeedAreaChip(title: "All", tint: p.world, selected: model.area == nil, help: "Trending across your whole feed") { model.selectArea(nil) }
            ForEach(model.areas) { a in
                FeedAreaChip(title: a.area.title, tint: a.area.hue.color(p), selected: model.area == a.area, help: a.help) { model.selectArea(a.area) }
            }
            Spacer(minLength: 0)
        }
    }
}

struct FeedAreaChip: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var title: String
    var tint: Color
    var selected: Bool
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Circle().fill(tint).frame(width: 6, height: 6)
                Text(title).font(.system(size: 11.5, weight: selected ? .semibold : .medium)).lineLimit(1)
            }
            .foregroundStyle(selected ? p.ink : (hover ? p.text : p.dim))
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(Capsule().fill(selected ? tint.opacity(0.16) : (hover ? tint.opacity(0.08) : p.card)))
            .overlay(Capsule().strokeBorder(selected ? tint.opacity(0.7) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

extension FeedArea {
    var hue: ChipHue {
        switch self {
        case .tech: .blue
        case .finance: .green
        case .politics: .coral
        case .science: .teal
        case .sport: .amber
        case .culture: .violet
        case .world: .sand
        }
    }
}

struct FeedTopicCard: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var topic: FeedTopic
    var selected: Bool
    /// ✕ on hover: hide for three days.
    var dismiss: (() -> Void)?
    var action: () -> Void

    var body: some View {
        let c = topic.hue.color(p)
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        ZStack(alignment: .topTrailing) {
            Button(action: action) {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Circle().fill(c).frame(width: 8, height: 8)
                        Text(topic.name).font(.system(size: 13.5 * APType.scale, weight: .semibold)).foregroundStyle(p.ink)
                            .lineLimit(2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        if topic.isNew {
                            Text("New").font(.system(size: 9.5, weight: .bold)).foregroundStyle(c)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Capsule().fill(c.opacity(0.16)))
                                .fixedSize()
                        }
                        Spacer(minLength: 14)
                    }
                    Text(topic.countLine).font(APType.meta).foregroundStyle(c).lineLimit(1)
                    if !topic.why.isEmpty {
                        Text(topic.why).font(.system(size: 12 * APType.scale)).foregroundStyle(p.dim)
                            .lineLimit(2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.vertical, 9).padding(.horizontal, 12)
                .frame(width: 210, alignment: .topLeading)
                .frame(minHeight: 64, alignment: .topLeading)
                // Lifted, as Favourites (7 December 2026), without the amber edge. Chosen, the card takes its topic's
                // colour: it filters the list, which is not the same as a selected row.
                .background {
                    shape.fill(p.liftCard).apLiftShadow(p)
                    shape.fill(selected ? c.opacity(0.16) : (hover ? c.opacity(0.08) : .clear))
                }
                .overlay(shape.strokeBorder(selected ? c.opacity(0.8) : (hover ? c.opacity(0.4) : p.liftLine), lineWidth: 1))
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .apHelp(help)
            if hover, let dismiss {
                Button(action: dismiss) {
                    Image(systemName: "xmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.dim)
                        .frame(width: 18, height: 18)
                        .background(Circle().fill(p.card2))
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .padding(6)
                .apHelp("Hide this topic for 3 days")
                .accessibilityLabel(Text("Hide \(topic.name) for 3 days"))
            }
        }
        .onHover { hover = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(topic.name), \(topic.countLine)" + (topic.isNew ? ", new" : "")))
        .accessibilityValue(Text(selected ? "Showing only this topic" : ""))
    }

    /// What is new (at most eight words), then what a click does.
    var help: String {
        let click = selected ? "Click to show everything again" : "Click to see only its \(topic.itemIDs.count) \(topic.itemIDs.count == 1 ? "story" : "stories")"
        return topic.new.isEmpty ? click : "New: \(topic.new)\n\(click)"
    }
}

/// "Showing 7 stories about iPhone 18 reviews", More context, Clear; the web note when it has come.
struct FeedTopicBanner: View {
    @Environment(\.apPalette) private var p
    var model: FeedInsightsModel
    var topic: FeedTopic
    var openSettings: (() -> Void)?

    var body: some View {
        let c = topic.hue.color(p)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Circle().fill(c).frame(width: 9, height: 9)
                (Text("Showing \(topic.itemIDs.count) \(topic.itemIDs.count == 1 ? "story" : "stories") about ") + Text(topic.name).fontWeight(.semibold))
                    .font(APType.row).foregroundStyle(p.ink).lineLimit(1)
                Spacer(minLength: 8)
                if model.context[topic.id] == nil {
                    PillButton("More context", symbol: "globe", primary: c, compact: false,
                               help: "Search the web for background on this topic (Grok research)") { model.moreContext(topic) }
                }
                PillButton("Show all", symbol: "xmark", help: "Show every item again") { model.clearFilter() }
            }
            if let web = model.context[topic.id] {
                FeedWebNoteView(state: web, openSettings: openSettings)
            }
        }
        .padding(.vertical, 10).padding(.horizontal, 14)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(c.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(c.opacity(0.35), lineWidth: 1))
    }
}

struct FeedAskField: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: FeedInsightsModel
    /// Inside the chat card: a follow-up.
    var inChat = false
    @State private var exampleIndex = 0

    private var currentExample: String? {
        guard !inChat, !AskScope.feed.examples.isEmpty else { return nil }
        return AskScope.feed.examples[exampleIndex % AskScope.feed.examples.count]
    }

    var body: some View {
        AskInputField(
            text: $model.question,
            title: inChat ? "Ask a follow-up…" : AskScope.feed.title,
            example: currentExample,
            tint: p.voice,
            isWorking: model.asking,
            helpText: inChat
                ? "Ask more about these answers or the items they link to (↩). Esc closes the chat; it stays until New chat."
                : AskScope.feed.helpText,
            onSubmit: { Task { await model.ask() } },
            onEscape: {
                guard model.chatShowing else { return false }
                model.closeChat()
                return true
            }
        )
        .task(id: inChat || staticRendering) {
            guard !inChat, !staticRendering, AskScope.feed.examples.count > 1 else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(6))
                guard !Task.isCancelled else { return }
                exampleIndex = (exampleIndex + 1) % AskScope.feed.examples.count
            }
        }
    }
}

/// The item open in the reader, as the chat offers it.
public struct FeedChatReaderItem: Sendable, Hashable {
    public var id: Int64
    public var title: String
    /// The item as Ask about this item knows it: the chip under the field opens the reader's panel for it.
    public var subject: KnowledgeSubject?
    public init(id: Int64, title: String, subject: KnowledgeSubject? = nil) { self.id = id; self.title = title; self.subject = subject }
}

/// Under the folded field: "Continue chat" when a conversation is kept. Asking about one item happens on the reader's
/// summary (the Ask line, 7 December 2026), so there is no item chip here. Inside the feed chat, "Add to chat" still
/// brings the item into the conversation, to compare it with the rest.
struct FeedChatHints: View {
    var model: FeedInsightsModel
    var readerItem: FeedChatReaderItem?

    var body: some View {
        if model.hasConversation {
            HStack(spacing: 6) {
                FeedChatChip(title: "Continue chat", symbol: "bubble.left.and.bubble.right",
                             help: "Open the conversation again (\(model.exchanges.count) \(model.exchanges.count == 1 ? "question" : "questions"))") { model.openChat() }
                Spacer(minLength: 0)
            }
            .padding(.leading, 4)
        }
    }
}

/// A quiet chip under the field or inside the chat.
struct FeedChatChip: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var title: String
    var symbol: String
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 10, weight: .medium))
                Text(title).font(.system(size: 11.5, weight: .medium)).lineLimit(1)
            }
            .foregroundStyle(hover ? p.voice : p.dim)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(hover ? p.voice.opacity(0.10) : p.card))
            .overlay(Capsule().strokeBorder(p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(help)
    }
}

/// The conversation: a header (title, New chat, Expand or Back, ✕), the items asked about, the turns (scrolling at
/// most `turnsHeight` tall in the list, filling the column when expanded), then the follow-up field.
struct FeedChatCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: FeedInsightsModel
    var openSettings: (() -> Void)?
    var readerItem: FeedChatReaderItem?
    var turnsHeight: CGFloat
    var expanded: Bool
    /// The turns' own height, so a short conversation takes only the room it needs.
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            header
            if !model.attached.isEmpty { attachedRow }
            turns
            FeedAskField(model: model, inChat: true)
            if let item = readerItem, model.canAttach(item.id) {
                FeedChatChip(title: "Add to chat", symbol: "plus.bubble", help: "Bring \u{201C}\(item.title)\u{201D} into this chat, to compare it with the rest of your feed") {
                    model.attach(item.id)
                }
                .accessibilityLabel(Text("Add this item to feed chat"))
            }
        }
        .padding(.vertical, 10).padding(.horizontal, 12)
        .frame(maxHeight: expanded ? .infinity : nil, alignment: .top)
        .background(shape.fill(p.voiceBackground))
        .overlay(shape.strokeBorder(p.voiceLine, lineWidth: 1))
    }

    private var header: some View {
        HStack(spacing: 4) {
            if expanded {
                FeedChatChip(title: "Back", symbol: "chevron.left", help: "Back to the list") { model.setExpanded(false) }
                Spacer(minLength: 4)
            } else {
                WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 12, height: 12)
                Text("Ask about your feed").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.voice)
                Spacer(minLength: 4)
            }
            FeedIconButton(symbol: "square.and.pencil", help: "New chat: start again with no earlier questions") { model.newChat() }
            if !expanded {
                FeedIconButton(symbol: "arrow.up.left.and.arrow.down.right", help: "Expand the chat to the whole list") { model.setExpanded(true) }
            }
            FeedIconButton(symbol: "xmark", help: "Close (Esc). The chat stays until New chat.") { withAnimation(.easeOut(duration: 0.15)) { model.closeChat() } }
        }
        .frame(height: 24)
    }

    /// The items the reader added, each with ✕.
    private var attachedRow: some View {
        HStack(spacing: 6) {
            ForEach(model.attached, id: \.self) { id in
                if let i = model.item(id) {
                    HStack(spacing: 4) {
                        Image(systemName: "doc.text").font(.system(size: 9.5))
                        Text(i.title).font(.system(size: 11.5, weight: .medium)).lineLimit(1)
                        Button { model.detach(id) } label: { Image(systemName: "xmark").font(.system(size: 8.5, weight: .bold)) }
                            .buttonStyle(.plain).help("Leave this item out")
                    }
                    .foregroundStyle(p.text)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(p.card))
                    .overlay(Capsule().strokeBorder(p.line))
                    .help("Asking about \u{201C}\(i.title)\u{201D}: its text goes along with your questions")
                }
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder private var turns: some View {
        let list = VStack(alignment: .leading, spacing: 14) {
            ForEach(model.exchanges) { ex in
                FeedTurnView(model: model, exchange: ex, openSettings: openSettings).id(ex.id)
            }
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        if model.exchanges.isEmpty {
            EmptyView()
        } else if staticRendering {
            // An image render cannot scroll: the latest turns, clipped from the top.
            list.fixedSize(horizontal: false, vertical: true)
                .frame(maxHeight: expanded ? .infinity : turnsHeight, alignment: .bottom).clipped()
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    list.onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { contentHeight = $0 }
                }
                .frame(height: expanded ? nil : min(max(contentHeight, 40), turnsHeight))
                .frame(maxHeight: expanded ? .infinity : nil)
                .onAppear { if let last = model.exchanges.last { proxy.scrollTo(last.id, anchor: .bottom) } }
                .onChange(of: model.exchanges.last?.id) { _, id in
                    guard let id else { return }
                    withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo(id, anchor: .bottom) }
                }
                .onChange(of: model.exchanges.last?.state) { _, _ in
                    if let id = model.exchanges.last?.id { proxy.scrollTo(id, anchor: .bottom) }
                }
            }
        }
    }
}

/// One turn: the reader's question on the right, the answer under it with its citations and "Search the web".
struct FeedTurnView: View {
    @Environment(\.apPalette) private var p
    var model: FeedInsightsModel
    var exchange: FeedExchange
    var openSettings: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Spacer(minLength: 40)
                Text(exchange.question).font(.system(size: 12.5 * APType.scale, weight: .medium)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
                    .textSelection(.enabled)
            }
            answer
            if let web = exchange.web { FeedWebNoteView(state: web, openSettings: openSettings) }
            if let x = exchange.x {
                GrokXResultView(state: x, openSettings: openSettings)
                    .padding(.vertical, 8).padding(.horizontal, 12)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card2))
            }
        }
    }

    @ViewBuilder private var answer: some View {
        switch exchange.state {
        case .working(let partial):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if partial.isEmpty {
                    Text("Reading your feed…").font(APType.row.italic()).foregroundStyle(p.dim)
                } else {
                    Text(partial).font(APType.voice).foregroundStyle(p.text).lineSpacing(5).fixedSize(horizontal: false, vertical: true)
                }
                WorkingDots()
            }
        case .answered(let a):
            VStack(alignment: .leading, spacing: 8) {
                FeedAnswerText(answer: a, bare: true, open: { model.open?($0) })
                if !a.cited.isEmpty { sources(a) }
                webPill
            }
        case .notInFeed:
            VStack(alignment: .leading, spacing: 8) {
                Text(FeedInsightsModel.notInFeedText).font(APType.voice).foregroundStyle(p.text)
                webPill
            }
        case .failed(let why):
            HStack(spacing: 10) {
                Text(why).font(APType.meta).foregroundStyle(p.dim)
                if let openSettings, why.contains("Settings") { PillButton("Open Settings", compact: true, action: openSettings) }
            }
        case .onX:
            EmptyView()
        }
    }

    @ViewBuilder private var webPill: some View {
        let x = exchange.x == nil && model.canSearchX
        if exchange.web == nil || x {
            HStack(spacing: 6) {
                if exchange.web == nil {
                    FeedChatChip(title: "Search the web", symbol: "globe", help: "Look this up on the web and X (Grok research)") { model.searchWeb(exchange.id) }
                }
                if x {
                    FeedChatChip(title: "Search X via Grok", symbol: "at", help: GrokXChip.help) { model.searchX(exchange.id) }
                }
            }
        }
    }

    /// The answer's sources as small numbered chips; each opens the item in the reader, the chat stays.
    private func sources(_ a: FeedAnswer) -> some View {
        let items: [AskItem] = a.cited.compactMap { id in
            guard let i = model.item(id) else { return nil }
            return AskItem(id: String(id), area: .feeds, source: i.source, title: i.title, detail: i.summary, published: i.published)
        }
        return AskSourcesList(items: items, showArea: false, tint: p.voice, helpSuffix: "the chat stays") { item in
            if let id = Int64(item.id) { model.open?(id) }
        }
    }
}

/// The answer with its citations as small numbered links; a click opens the item in the reader. Reuses `AskCitedText`.
struct FeedAnswerText: View {
    @Environment(\.apPalette) private var p
    var answer: FeedAnswer
    /// Inside the answer card: no mark or tint of its own.
    var bare = false
    var open: (Int64) -> Void

    var body: some View {
        if bare { text } else { framed }
    }

    private var askAnswer: AskAnswer {
        AskAnswer(
            parts: answer.parts.map {
                switch $0 {
                case .text(let s): .text(s)
                case .cite(let n, let id): .cite(n, String(id))
                }
            },
            cited: answer.cited.map(String.init)
        )
    }

    private var text: some View {
        AskCitedText(answer: askAnswer, tint: p.voice) { id in
            if let num = Int64(id) { open(num) }
        }
    }

    private var framed: some View {
        HStack(alignment: .top, spacing: 10) {
            WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 18, height: 18).padding(.top, 1)
            text
            Spacer(minLength: 0)
        }
        .padding(.vertical, 10).padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine, lineWidth: 1))
    }
}

struct FeedWebNoteView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openURL) private var openURL
    var state: FeedExchange.Web
    var openSettings: (() -> Void)?

    var body: some View {
        switch state {
        case .working:
            HStack(spacing: 8) {
                WorkingDots()
                Text("Searching the web…").font(APType.meta).foregroundStyle(p.dim)
            }
        case .done(.note(let note)):
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "globe").font(.system(size: 11)).foregroundStyle(p.faint)
                    Text("From the web").font(APType.chip).foregroundStyle(p.dim)
                }
                .help(GrokResearchItem.footer)
                Text(note.summary).font(APType.body).foregroundStyle(p.text).lineSpacing(4).fixedSize(horizontal: false, vertical: true)
                ForEach(note.points, id: \.self) { pt in
                    Text("• " + pt).font(APType.meta).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                }
                ForEach(note.links) { l in
                    Button { openURL(l.url) } label: {
                        Text(l.title).font(APType.meta).foregroundStyle(p.voice).lineLimit(1).underline()
                    }
                    .buttonStyle(.plain)
                    .help(l.url.absoluteString)
                }
            }
            .padding(.vertical, 8).padding(.horizontal, 12)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card2))
        case .done(.unavailable(let why)), .done(.failed(let why)):
            HStack(spacing: 10) {
                Text(why).font(APType.meta).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                if case .done(.unavailable) = state, let openSettings { PillButton("Open Settings", compact: true, action: openSettings) }
            }
        }
    }
}

enum GrokXChip {
    static let help = "Search recent posts on X for this, live, with Grok (one run on your xAI key, roughly 5 to 15 cents)"
}
