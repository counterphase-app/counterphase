// Earlier and History (docs/proposals/2026-12-04-agents-polish-fable.md, section 5): a plain list on the page's
// background, day titles, one row per answer or finished turn. The title comes first and has the row's whole width
// after the time (up to two lines); what it was about (the item, or the project) is demoted to a faint line under it.
// The entry open in Latest's place stays in the list, highlighted, so the list holds still.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

/// One row in Earlier or History.
public struct EarlierLine: Sendable, Hashable, Identifiable {
    public enum Target: Sendable, Hashable { case exchange(String), status(String) }
    var project = ""
    var projectRoot: String?
    var chatTitle: String?
    public var id: String
    public var ts: Date
    /// When the user asked (for request exchanges), shown quietly beside the question.
    public var asked: Date? = nil
    /// The question the user asked (for request exchanges), when distinct from the reply line.
    public var question: String? = nil
    /// Whether this exchange was archived (shown quietly in the agent's history; still opens in full).
    public var archived = false
    /// The title: the line-writer's line, else the reply's first line, else the question or the chat's title.
    public var line: String
    /// The faint line under it: the attached item's title, or the project; "" for nothing.
    public var detail: String
    /// The item's kind icon beside `detail`.
    public var symbol: String?
    /// A coding agent's turn: it opens in its own app (↗ on hover).
    public var coding = false
    public var target: Target

    public init(id: String, ts: Date, line: String, detail: String, symbol: String? = nil, coding: Bool = false, target: Target) {
        self.id = id; self.ts = ts; self.line = line; self.detail = detail; self.symbol = symbol; self.coding = coding; self.target = target
    }

    /// An answer: its reply line, what the user asked (with its time), and the item it was about.
    init(exchange e: AgentExchange, id: String? = nil, archived: Bool = false) {
        let q = AgentExchange.questionTitle(e.prompt)
        let reply = e.title
        self.init(id: id ?? e.id, ts: e.ts, line: reply, detail: e.item?.title ?? "", symbol: e.item?.symbol, target: .exchange(e.id))
        self.asked = e.asked
        self.question = q
        self.archived = archived
    }

    /// A finished coding turn: the model's line, else the chat's title; the project under it.
    init(status s: AgentStatus) {
        self.init(id: s.id, ts: s.ts, line: s.summary.map(AgentUpdateLine.unclipped) ?? s.title, detail: s.whereLabel,
                  coding: true, target: .status(s.id))
        project = s.project
        projectRoot = s.projectRoot
        chatTitle = s.historyChatTitle
    }

    /// The entry this row opens (an answer's request id).
    var exchangeID: String? { if case .exchange(let id) = target { id } else { nil } }
}

/// One Earlier or History row: the time in a 44 pt gutter, the title (two lines), the faint detail line.
struct EarlierRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var model: AgentsModel
    var line: EarlierLine
    /// The entry open in Latest's place.
    var open = false
    /// An archived entry in History: Restore puts it back.
    var restore: (() -> Void)? = nil
    var action: () -> Void

    var body: some View {
        let time = AgentHistory.time(line.ts, calendar: model.calendar)
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(time).font(APType.time.monospacedDigit()).foregroundStyle(p.faint)
                    .frame(width: 44, alignment: .leading)
                VStack(alignment: .leading, spacing: 2) {
                    if let question = line.question {
                        HStack(spacing: 4) {
                            Text("You:").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.faint).fixedSize()
                            Text(question).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
                            if let asked = line.asked {
                                let askedTime = AgentsModel.clock(asked, now: line.ts, calendar: model.calendar, includeOlderTime: true)
                                Text("· \(askedTime)").font(.system(size: 11)).monospacedDigit().foregroundStyle(p.faint).fixedSize()
                            }
                        }
                    }
                    HStack(spacing: 6) {
                        Text(line.line).font(.system(size: 13, weight: open ? .semibold : .regular)).foregroundStyle(p.text)
                            .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if line.archived, restore == nil {
                            Text("Archived").font(.system(size: 10.5, weight: .medium)).foregroundStyle(p.faint).fixedSize()
                        }
                    }
                    if !line.detail.isEmpty {
                        HStack(spacing: 4) {
                            if let symbol = line.symbol { Image(systemName: symbol).font(.system(size: 9.5)) }
                            Text(line.detail).font(.system(size: 11.5)).lineLimit(1)
                        }
                        .foregroundStyle(p.faint)
                    }
                }
                if let restore {
                    Button("Restore", action: restore).buttonStyle(.plain)
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents).fixedSize().padding(.leading, 8)
                        .apHelp("Archived. Restore puts it back on its agent's page, as read.")
                }
                if line.coding, hover {
                    Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim).padding(.leading, 6)
                }
            }
            .padding(.vertical, 6).padding(.horizontal, 8)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
                .fill(open ? p.agents.opacity(p.isDark ? 0.18 : 0.09) : hover ? p.card2 : Color.clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(line.coding ? "\(line.line)\nOpens in its own app." : line.line)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text([line.question.map { "You asked \($0)" }, line.line, time, line.detail].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")))
        .accessibilityAddTraits(open ? [.isButton, .isSelected] : .isButton)
    }
}

struct EarlierList: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var lines: [EarlierLine]
    var inRail = false
    /// Request history counts the result already open in Latest towards its first page.
    var initialLimit: Int? = nil
    /// Older rows remain in the store beyond the currently loaded page.
    var canLoadMore = false
    var loadMore: (() -> Void)? = nil
    @State private var shownLimit: Int? = nil

    static let shownUnderLatest = 8
    static let pageSize = 50

    var body: some View {
        let cap = shownLimit ?? initialLimit ?? (inRail ? Self.pageSize : Self.shownUnderLatest)
        let sorted = lines.sorted { $0.ts > $1.ts }
        let shown = Array(sorted.prefix(cap))
        let days = Dictionary(grouping: shown) { model.calendar.startOfDay(for: $0.ts) }.sorted { $0.key > $1.key }
        VStack(alignment: .leading, spacing: 10) {
            ForEach(days, id: \.key) { day, items in
                VStack(alignment: .leading, spacing: 0) {
                    Text(AgentHistory.dayTitle(day, now: model.now(), calendar: model.calendar)).font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(p.dim).padding(.bottom, 4).padding(.leading, 8)
                    ForEach(items.sorted { $0.ts > $1.ts }) { l in
                        EarlierRow(model: model, line: l, open: l.exchangeID != nil && l.exchangeID == model.page.opened) { model.openEarlier(l) }
                    }
                }
            }
            if lines.count > cap {
                let remaining = lines.count - cap
                Button(canLoadMore ? "Show more" : "Show \(remaining) more") {
                    shownLimit = cap + Self.pageSize
                }.buttonStyle(.plain)
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents).padding(.leading, 8)
            } else if canLoadMore, let loadMore {
                Button("Show more") {
                    shownLimit = cap + Self.pageSize
                    loadMore()
                }.buttonStyle(.plain)
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents).padding(.leading, 8)
            }
        }
    }
}

// MARK: - History

/// Each project keeps its own reading position and local display name.
struct AgentHistoryView: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel

    var body: some View {
        let groups = HistoryProject.groups(model.historyLines(days: model.historyDays))
        VStack(alignment: .leading, spacing: 14) {
            Text("History").font(APType.sectionTitle).foregroundStyle(p.ink)
            Rectangle().fill(p.line).frame(height: 1)
            if groups.isEmpty {
                Text(model.historyEmpty).font(.system(size: 13.5)).foregroundStyle(p.dim)
            }
            ForEach(groups) { group in
                HistoryProjectSection(model: model, group: group)
            }
        }
        .task(id: groups.map { [$0.id, $0.signature] }) { await model.updateLabels(groups) }
    }
}

private struct HistoryProjectSection: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var group: HistoryProject
    @State private var editing = false
    @State private var draft = ""

    var body: some View {
        let labels = model.projectLabels
        let expanded = !labels.collapsed.contains(group.id)
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Button {
                    if expanded { model.projectLabels.collapsed.insert(group.id) }
                    else { model.projectLabels.collapsed.remove(group.id) }
                    model.persistLabels?(model.projectLabels)
                } label: {
                    Label(labels.name(group), systemImage: expanded ? "chevron.down" : "chevron.right")
                        .font(.headline).foregroundStyle(p.agents)
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                .help(group.id.hasPrefix("/") ? group.id : group.folder)
                Spacer()
                Button {
                    draft = labels.name(group)
                    editing = true
                } label: { Image(systemName: "pencil") }
                .buttonStyle(.plain).foregroundStyle(p.dim)
                .accessibilityLabel("Rename project").help("Rename this project on this Mac")
                .popover(isPresented: $editing) {
                    VStack(alignment: .leading) {
                        TextField("Project name", text: $draft).onSubmit { saveName() }
                        Button("Save", action: saveName)
                    }.padding().frame(width: 240)
                }
            }
            if let topic = labels.entry(group)?.topic {
                Text(topic).font(.subheadline).foregroundStyle(p.dim)
            }
            if expanded {
                ForEach(group.rows, id: \.line.id) { agent, line in
                    EarlierRow(model: model, line: display(line, agent), restore: model.isArchived(line) ? { model.restore(line) } : nil) {
                        model.openHistory(agent, line)
                    }
                }
            }
        }
    }

    private func display(_ line: EarlierLine, _ agent: String) -> EarlierLine {
        var display = line
        let day = AgentHistory.dayTitle(model.calendar.startOfDay(for: line.ts), now: model.now(), calendar: model.calendar)
        var details = [agent, day]
        if let title = line.chatTitle, title != line.line { details.append(title) }
        if !line.coding, !line.detail.isEmpty { details.append(line.detail) }
        display.detail = details.joined(separator: " · ")
        return display
    }

    private func saveName() {
        let name = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        model.projectLabels.names[group.id] = name.isEmpty ? nil : String(name.prefix(60))
        model.persistLabels?(model.projectLabels)
        editing = false
    }
}
