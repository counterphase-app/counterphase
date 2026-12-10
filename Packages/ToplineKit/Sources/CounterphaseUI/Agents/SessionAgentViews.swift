// A session agent's page (Claude Code, Codex, T3 Code), ordered by what matters now, not by recency (Marc, 7 December
// 2026: "Latest is confusing. Because it's so prominent it feels like it's still important but it could be over for
// hours"). Sections only when they have something: Needs you (cards, as on the Brief), Working now (compact live rows),
// then Recent: every finished session as a quiet list grouped Today / Yesterday / Earlier. Finished work never gets a
// big card. With nothing waiting and nothing running, one plain line at the top says so. Finished rows fade with age;
// one the owner has not seen yet carries a small New dot. Keys: → or ↩ enters the list, ↑/↓ move, ↩ and O open the
// session in its app, E archives it, ← or Esc leaves the list.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

/// How a finished session reads by age: normal within the hour, dimmer through the day, faint after ~12 hours.
@MainActor enum SessionAge: Equatable, Sendable {
    case fresh, today, old

    static let freshFor: TimeInterval = 3_600
    static let dayFor: TimeInterval = 12 * 3_600

    static func of(_ ts: Date, now: Date) -> SessionAge {
        let age = now.timeIntervalSince(ts)
        return age < freshFor ? .fresh : age < dayFor ? .today : .old
    }

    /// The row's text strength.
    var opacity: Double {
        switch self {
        case .fresh: 1
        case .today: 0.8
        case .old: 0.6
        }
    }

    /// "just now", "12 min ago", "2 h ago" within ~12 hours; then the clock ("Sun 23:55", "23:55" today).
    static func when(_ ts: Date, now: Date, calendar: Calendar = .current) -> String {
        guard now.timeIntervalSince(ts) < dayFor else { return AgentsModel.clock(ts, now: now, calendar: calendar) }
        return AgentConnection.ago(ts, now: now)
    }
}

/// A session agent's page as sections, top to bottom; each is absent when empty.
struct SessionPageSections: Equatable {
    var needsYou: [AgentStatus]
    var working: [AgentStatus]
    var recent: [AgentStatus]
    /// Nothing needs the owner and nothing runs: the page opens with `calmLine`.
    var calm: Bool
    var calmLine: String

    enum Kind: String { case needsYou, working, recent }

    /// The order on screen.
    var order: [Kind] {
        [(Kind.needsYou, needsYou.isEmpty), (.working, working.isEmpty), (.recent, recent.isEmpty)].filter { !$0.1 }.map(\.0)
    }
}

extension AgentsModel {
    /// What the session agent's page shows, in order.
    func sessionSections(of row: AgentListRow) -> SessionPageSections {
        let t = now()
        let items = visible.filter { belongs($0, to: row.key) }
        let needs = items.filter { AgentTier.of($0, now: t) == .needsYou }.sorted { $0.ts > $1.ts }
        let guesses = items.filter { $0.parentID == nil && itemState($0) == .new }
        let posted = postedQuestions(of: row.key)
        let ex = exchanges(of: row.key)
        let waiting = ex.contains { $0.state == .waiting }
        let problems = ex.contains(where: isProblem)
        let working = runningActivity(of: row.key, in: items)
        let recent = finished(of: row.key, in: items)
        let hasCLIRuns = !(cliRunner?.visibleRuns(for: row.key).isEmpty ?? true)
        let calm = needs.isEmpty && guesses.isEmpty && posted.isEmpty && !problems && working.isEmpty && !waiting && !hasCLIRuns
        return SessionPageSections(needsYou: needs + guesses.filter { g in !needs.contains { $0.id == g.id } }, working: working,
                                   recent: recent, calm: calm, calmLine: calmLine(of: row, items: items))
    }

    /// "Nothing needs you. Last active 2 h ago." / "… Last active Sun 23:55."
    private func calmLine(of row: AgentListRow, items: [AgentStatus]) -> String {
        let last = items.lazy.filter { $0.parentID == nil }.map(\.ts).max()
        guard let last else { return "Nothing needs you. Nothing from \(row.name) in the last two days." }
        return "Nothing needs you. Last active \(SessionAge.when(last, now: now(), calendar: calendar))."
    }

    /// Working now, then Recent: what ↑/↓ walk through.
    func sessionKeyList(of row: AgentListRow) -> [AgentStatus] {
        runningActivity(of: row.key) + finished(of: row.key)
    }

    // MARK: New

    private func sessionSeenKey(_ s: AgentStatus) -> String { "session:\(s.doneKey)@\(Int(s.ts.timeIntervalSince1970))" }

    /// Finished in the last ~12 hours and not yet seen on this page or opened from it: a small New dot.
    func isNewSession(_ s: AgentStatus) -> Bool {
        [.replied, .done].contains(s.state) && now().timeIntervalSince(s.ts) < SessionAge.dayFor && page.seenGuesses[sessionSeenKey(s)] == nil
    }

    /// The rows have been on screen (or one was opened): no New dot next time. Kept with the seen guesses (30 days).
    func markSessionsSeen(_ list: [AgentStatus]) {
        let keys = list.filter(isNewSession).map(sessionSeenKey)
        guard !keys.isEmpty else { return }
        let t = now().timeIntervalSince1970
        let cutoff = t - AgentHistoryEntry.keep
        var seen = page.seenGuesses.filter { $0.value >= cutoff }
        for k in keys { seen[k] = t }
        page.seenGuesses = seen
        page.saveSeenGuesses?(seen)
    }

    /// True when the owner already opened/viewed this exact turn in the Agents tab.
    func isViewedInAgents(_ s: AgentStatus) -> Bool {
        page.seenGuesses[sessionSeenKey(s)] != nil
    }

    /// Marks any session (including Needs you / stopped) as viewed in Agents so it leaves the Brief immediately.
    /// If the agent posts a newer turn later (`s.ts` advances), the key changes and the new turn can surface again.
    func markViewedInAgents(_ s: AgentStatus) {
        let key = sessionSeenKey(s)
        guard page.seenGuesses[key] == nil else { return }
        let t = now().timeIntervalSince1970
        let cutoff = t - AgentHistoryEntry.keep
        var seen = page.seenGuesses.filter { $0.value >= cutoff }
        seen[key] = t
        page.seenGuesses = seen
        page.saveSeenGuesses?(seen)
    }

    /// Open a session in its app (↩, O, or the row's Open), and count it as seen.
    func openSession(_ s: AgentStatus) {
        page.sessionFocus = s.id
        markSessionsSeen([s])
        open(s)
    }

    // MARK: Keys

    /// A session agent's page keys while a session row has the focus; nil leaves the key to the page.
    func handleSessionKey(_ key: ShellKey, row: AgentListRow) -> Bool? {
        let list = sessionKeyList(of: row)
        guard let focus = page.sessionFocus else {
            // → or ↩ on the agent's page enters its list (↩ first shows the page in one column).
            if (key == .right || key == .enter), page.showingDetail, let first = list.first {
                page.sessionFocus = first.id
                return true
            }
            return nil
        }
        let i = list.firstIndex { $0.id == focus }
        switch key {
        case .down, .char("j"):
            guard let i else { page.sessionFocus = list.first?.id; return true }
            page.sessionFocus = list[min(i + 1, list.count - 1)].id
        case .up, .char("k"):
            guard let i, i > 0 else { page.sessionFocus = nil; return true }   // above the first row: back to the agents
            page.sessionFocus = list[i - 1].id
        case .enter, .char("o"):
            if let i { openSession(list[i]) }
        case .char("e"):
            guard let i, [.replied, .done].contains(list[i].state) else { return true }
            let next = list.indices.contains(i + 1) ? list[i + 1].id : i > 0 ? list[i - 1].id : nil
            archive(turn: list[i])
            page.sessionFocus = next
        case .left, .escape:
            page.sessionFocus = nil
        default:
            return nil
        }
        return true
    }
}

/// "Nothing needs you. Last active Sun 23:55." One quiet line; the composer above stays.
struct SessionCalmLine: View {
    @Environment(\.apPalette) private var p
    var text: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle").font(.system(size: 12, weight: .medium)).foregroundStyle(p.faint)
            Text(text).font(.system(size: 13.5)).foregroundStyle(p.dim)
        }
        .padding(.bottom, BlockTitle.after)
        .accessibilityElement(children: .combine)
    }
}

/// A live session: a pulsing dot, its title, where and on which model, and the step it is on. Compact; the
/// conversation stays in its app.
struct SessionLiveRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var model: AgentsModel
    var status: AgentStatus
    var focused: Bool

    var body: some View {
        let meta = [status.whereLabel, status.modelName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            WorkingDots(tint: p.today, size: 3.5).frame(width: 18, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(status.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    if !meta.isEmpty {
                        Text(meta).font(APType.meta).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                    }
                }
                HStack(spacing: 6) {
                    Text(model.statusLine(status)).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1)
                    if model.isWritingStatus(status) { WorkingDots(tint: p.agents.opacity(0.7), size: 3) }
                }
                .apHelp(model.statusHelp(status))
                if let helpers = model.helperLine(of: status.id) {
                    Text(helpers).font(APType.chip).foregroundStyle(p.faint).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if (hover || focused), model.canOpen(status) {
                PillButton("Open", icon: .open, key: "O", compact: true) { model.openSession(status) }
                    .apHelp(AgentRowView.openHelp(status, model: model))
            }
            Text(SessionAge.when(status.ts, now: model.now(), calendar: model.calendar))
                .font(APType.time.monospacedDigit()).foregroundStyle(p.faint).fixedSize()
        }
        .padding(.vertical, 7).padding(.horizontal, 10)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
            .fill(focused ? p.agents.opacity(p.isDark ? 0.18 : 0.09) : hover ? p.card2 : p.card))
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(["Working", status.title, meta, model.statusLine(status)].filter { !$0.isEmpty }.joined(separator: ", ")))
        .accessibilityAddTraits(focused ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(named: Text("Open in \(CodingEntryView.app(status))")) { model.openSession(status) }
    }
}

/// Recent: finished sessions in one quiet list, grouped Today / Yesterday / Earlier.
struct SessionRecentBlock: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.controlActiveState) private var active
    var model: AgentsModel
    var sessions: [AgentStatus]
    /// The rows that were new when the page appeared: the dot stays put while it is read, and goes next time.
    @State private var newOnArrival: Set<String>?
    @State private var showAll = false
    static let shown = 12

    var body: some View {
        let list = showAll ? sessions : Array(sessions.prefix(Self.shown))
        let newIDs = newOnArrival ?? Set(sessions.filter(model.isNewSession).map(\.id))
        BlockTitle("Recent")
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Self.groups(list, now: model.now(), calendar: model.calendar), id: \.title) { group in
                VStack(alignment: .leading, spacing: 0) {
                    Text(group.title).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint)
                        .padding(.leading, 10).padding(.bottom, 3)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(group.rows) { s in
                        SessionRecentRow(model: model, status: s, isNew: newIDs.contains(s.id), focused: model.page.sessionFocus == s.id)
                    }
                }
            }
            if sessions.count > Self.shown {
                Button(showAll ? "Show fewer" : "Show \(sessions.count - Self.shown) more") { showAll.toggle() }
                    .buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents).padding(.leading, 10)
            }
        }
        .padding(.bottom, BlockTitle.after)
        .onAppear { if newOnArrival == nil { newOnArrival = newIDs } }
        .task(id: sessions.map(\.id)) {
            // On screen for a second in the key window: seen, so the dot is gone next time.
            guard !staticRendering else { return }
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, active == .key else { return }
            model.markSessionsSeen(list)
        }
    }

    struct Group { var title: String; var rows: [AgentStatus] }

    /// Today, Yesterday, Earlier; newest first, empty groups left out.
    static func groups(_ list: [AgentStatus], now: Date, calendar: Calendar) -> [Group] {
        let sorted = list.sorted { $0.ts > $1.ts }
        let yesterday = calendar.date(byAdding: .day, value: -1, to: now) ?? now
        let today = sorted.filter { calendar.isDate($0.ts, inSameDayAs: now) }
        let yest = sorted.filter { calendar.isDate($0.ts, inSameDayAs: yesterday) }
        let rest = sorted.filter { !calendar.isDate($0.ts, inSameDayAs: now) && !calendar.isDate($0.ts, inSameDayAs: yesterday) }
        return [Group(title: "Today", rows: today), Group(title: "Yesterday", rows: yest), Group(title: "Earlier", rows: rest)]
            .filter { !$0.rows.isEmpty }
    }
}

/// One finished session: New dot, title, where · model, the time and its state word; Open and Archive on hover.
struct SessionRecentRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var model: AgentsModel
    var status: AgentStatus
    var isNew: Bool
    var focused: Bool

    /// "Finished", "Asks you", "Stopped early".
    static func stateWord(_ s: AgentStatus) -> String {
        if s.guess != nil { return AgentStatus.asksDetail }
        if s.detail == "Stopped early" { return s.detail }
        return s.state == .done ? "Done" : "Finished"
    }

    static func meta(_ s: AgentStatus) -> String {
        [s.whereLabel, s.modelName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        let age = SessionAge.of(status.ts, now: model.now())
        let meta = Self.meta(status)
        let when = SessionAge.when(status.ts, now: model.now(), calendar: model.calendar)
        let app = CodingEntryView.app(status)
        HStack(alignment: .center, spacing: 8) {
            Circle().fill(isNew ? p.agents : Color.clear).frame(width: 6, height: 6)
                .apHelp(isNew ? "New: finished since you last looked" : "")
            VStack(alignment: .leading, spacing: 1) {
                Text(status.title).font(.system(size: 13, weight: isNew ? .semibold : .regular)).foregroundStyle(p.ink).lineLimit(1)
                if !meta.isEmpty {
                    Text(meta).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                }
            }
            .opacity(age.opacity)
            .frame(maxWidth: .infinity, alignment: .leading)
            if hover || focused {
                HStack(spacing: 4) {
                    if model.canOpen(status) {
                        PillButton("Open", icon: .open, key: "O", compact: true) { model.openSession(status) }
                            .apHelp("Opens it in \(app); the conversation stays there.")
                    }
                    PillButton("Archive", key: "E", compact: true) { model.archive(turn: status) }
                        .apHelp(model.archiveHelp(status.agent) + " Its own Mark done in \(app) is separate.")
                }
            } else {
                Text(Self.stateWord(status)).font(APType.chip).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                Text(when).font(APType.time.monospacedDigit()).foregroundStyle(p.faint).fixedSize()
                    .frame(minWidth: 62, alignment: .trailing)
            }
        }
        .padding(.vertical, 5).padding(.horizontal, 10)
        .frame(minHeight: 36)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
            .fill(focused ? p.agents.opacity(p.isDark ? 0.18 : 0.09) : hover ? p.card2 : Color.clear))
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .onTapGesture(count: 2) { model.openSession(status) }
        .onTapGesture { model.page.sessionFocus = status.id }
        .apHelp(model.statusHelp(status))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text([isNew ? "New" : "", status.title, meta, Self.stateWord(status), when].filter { !$0.isEmpty }.joined(separator: ", ")))
        .accessibilityAddTraits(focused ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { model.openSession(status) }
        .accessibilityAction(named: Text("Open in \(app)")) { model.openSession(status) }
        .accessibilityAction(named: Text("Archive")) { model.archive(turn: status) }
    }
}
