// The Agents page's left column (docs/proposals/2026-12-04-agents-polish-fable.md): one row per agent, Add an agent…,
// History pinned at the foot. Three cues, all still: Needs you (indigo), a new answer (a small indigo dot), health
// (amber); only WorkingDots move. Short titles, explanations on hover.
// Two fixed sections since 9 December 2026 (docs/proposals/2026-12-09-agents-pane-redesign-fable.md §2): Personal,
// then Coding, each in an order that never changes with state; the section label carries a faint count instead.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

// MARK: - What Agents is for

/// One quiet line under the Agents heading: Counterphase tells you what your agents need and hands them work; you run
/// them in their own apps. Hidden for good with ×; the ⓘ beside the heading keeps the full explanation.
struct AgentsIntro: View {
    @Environment(\.apPalette) private var p
    static let hiddenKey = "agents.intro.hidden"
    static let line = "See what your agents need and hand them new work. Do the rest in their own apps."
    static let detail = "Counterphase isn't where you run your agents. It tells you when one finishes, fails or needs you, "
        + "and lets you hand it a new task quickly. To chat with an agent, review its changes or steer it, open its own app, "
        + "such as T3 Code, Claude Code or Codex."
    var hide: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            Text(Self.line).font(.system(size: 12)).foregroundStyle(p.dim)
                .fixedSize(horizontal: false, vertical: true)
                .apHelp(Self.detail)
            Spacer(minLength: 4)
            Button(action: hide) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                    .frame(width: 16, height: 16).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .apHelp("Hide this note. The ⓘ next to Agents still explains it.")
        }
    }
}

// MARK: - The list

struct AgentListColumn: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    @AppStorage(AgentsIntro.hiddenKey) private var introHidden = false

    var body: some View {
        let rows = model.agentRows
        let selected = model.selectedRow(in: rows)?.key
        VStack(alignment: .leading, spacing: 0) {
            header.padding(EdgeInsets(top: 34, leading: 18, bottom: 12, trailing: 14))
            if !introHidden {
                AgentsIntro { introHidden = true }.padding(EdgeInsets(top: 0, leading: 18, bottom: 12, trailing: 14))
            }
            Rectangle().fill(p.line).frame(height: 1)
            Group {
                if staticRendering {
                    Color.clear.overlay(alignment: .top) { list(rows, selected).fixedSize(horizontal: false, vertical: true) }.clipped()
                } else {
                    ScrollView { list(rows, selected) }
                }
            }
            if model.historyDays > 0 {
                Rectangle().fill(p.line).frame(height: 1)
                AgentHistoryRow(model: model, selected: model.page.history)
                    .padding(.horizontal, 10).padding(.vertical, 8)
            }
        }
        .background(p.background)
    }

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "point.3.connected.trianglepath.dotted").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.agents)
                .frame(width: 26, height: 26)
                .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(p.agents.opacity(p.isDark ? 0.22 : 0.14)))
            Text("Agents").font(APType.sectionTitle).foregroundStyle(p.ink)
            InfoHover(text: AgentsIntro.detail)
            Spacer(minLength: 6)
        }
    }

    private func list(_ rows: [AgentListRow], _ selected: String?) -> some View {
        VStack(spacing: 4) {
            if rows.isEmpty {
                Text("Connect an agent to see its work here.").font(.system(size: 12.5)).foregroundStyle(p.faint)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8).padding(.top, 6)
            }
            ForEach(AgentsModel.sections(rows)) { section in
                if section.titled {
                    AgentSectionLabel(section: section)
                        .padding(.top, section.family == AgentFamily.allCases.first ? 0 : 10)
                }
                ForEach(section.rows) { r in
                    AgentListRowView(model: model, row: r, selected: r.key == selected)
                        .contentShape(Rectangle())
                        .onTapGesture { model.selectAgent(r.key) }
                }
            }
            if model.canAddAgent {
                Button { model.startAddingAgent() } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "plus").font(.system(size: 11, weight: .semibold)).frame(width: 26)
                        Text("Add an agent…").font(.system(size: 12.5, weight: .medium))
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(p.agents)
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .apHelp("Opens the set-up: agents on this Mac, Hermes on another computer, or an assistant that emails you.")
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 10)
    }
}

/// "Personal                     1 needs you": a section's label, with its count faint at the trailing edge.
struct AgentSectionLabel: View {
    @Environment(\.apPalette) private var p
    var section: AgentListSection

    var body: some View {
        HStack(spacing: 6) {
            Text(section.title).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 4)
            if let count = section.count {
                Text(count).font(APType.chip.monospacedDigit()).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                    .apHelp(section.countHelp)
            }
        }
        .padding(.horizontal, 10).padding(.bottom, 2)
        .accessibilityElement(children: .combine)
    }
}

/// One agent: symbol, name and, when it is not quiet, a state dot and word (else the time it was last heard from,
/// faint), then one line; a small dot at the trailing edge for a new answer.
struct AgentListRowView: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var row: AgentListRow
    var selected: Bool

    static func color(_ s: AgentRowState, _ p: APPalette) -> Color {
        switch s {
        case .needsYou: p.agents
        case .working: p.today
        case .ready: p.faint
        case .notUpdating, .cantReach: p.mail
        }
    }

    var body: some View {
        let tint = Self.color(row.state, p)
        HStack(alignment: .top, spacing: 10) {
            AgentAvatar(spec: model.iconSpec(row), size: 28)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(row.name).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    Spacer(minLength: 4)
                    if row.state != .ready {
                        StateDot(state: row.state, tint: tint)
                        Text(row.state == .needsYou && row.needsCount > 1 ? "\(row.state.word) \(row.needsCount)" : row.state.word)
                            .font(APType.chip.monospacedDigit()).foregroundStyle(tint).lineLimit(1).fixedSize()
                            .apHelp(row.stateHelp)
                    } else if let latest = row.latest {
                        Text(AgentsModel.rowTime(latest, now: model.now(), calendar: model.calendar)).font(APType.chip.monospacedDigit())
                            .foregroundStyle(p.faint).lineLimit(1).fixedSize()
                            .apHelp(row.stateHelp)
                    }
                }
                HStack(spacing: 5) {
                    Text(row.line.isEmpty ? " " : row.line).font(.system(size: 12.5))
                        .foregroundStyle(row.newAnswer || row.state == .needsYou ? p.text : p.dim).lineLimit(1)
                    if row.asking || row.writing { WorkingDots(tint: p.agents.opacity(0.7), size: 3.5) }
                    Spacer(minLength: 0)
                    if row.newAnswer {
                        Circle().fill(p.agents).frame(width: 7, height: 7).apHelp("A new answer you haven't read yet")
                    }
                }
                .apHelp(row.lineHelp ?? row.line)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
            .fill(selected ? p.agents.opacity(p.isDark ? 0.2 : 0.1) : Color.clear))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(row.accessibilityLabel))
        .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
    }
}

/// The state dot: filled, or hollow for Ready.
struct StateDot: View {
    var state: AgentRowState
    var tint: Color
    var body: some View {
        if state == .ready { Circle().strokeBorder(tint, lineWidth: 1.2).frame(width: 7, height: 7) }
        else { Circle().fill(tint).frame(width: 7, height: 7) }
    }
}

/// Pinned at the list's foot: all agents' History.
struct AgentHistoryRow: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var selected: Bool

    var body: some View {
        let summary = model.historySummary
        Button { model.selectHistory() } label: {
            HStack(spacing: 10) {
                Image(systemName: "clock.arrow.circlepath").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                    .frame(width: 28, height: 28)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
                Text("History").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text(summary).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
                .fill(selected ? p.agents.opacity(p.isDark ? 0.2 : 0.1) : Color.clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .apHelp("What your agents finished. One line per piece of work.")
        .accessibilityLabel(Text("History, \(summary)"))
    }
}
