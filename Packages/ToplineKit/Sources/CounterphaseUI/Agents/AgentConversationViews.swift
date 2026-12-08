// An email agent's conversation on its page (AgentConversation.swift): the agent's lines on the left with its icon, the
// owner's on the right, tinted, each with its receipt; day separators; quiet lines smaller; Show cleared at the end.
// Short titles; the detail is on hover. Synthetic fixtures only in previews and tests.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

/// "Counterphase emails Muse your messages and shows its replies here. Muse answers when it checks its mail." Once,
/// quietly, under the header; the detail on hover.
struct AgentPromiseLine: View {
    @Environment(\.apPalette) private var p
    var name: String
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "envelope").font(.system(size: 10.5)).foregroundStyle(p.faint)
            Text(AgentMailPromise.line(name)).font(.system(size: 12)).foregroundStyle(p.dim)
                .fixedSize(horizontal: false, vertical: true)
        }
        .apHelp(AgentMailPromise.help(name))
        .accessibilityElement(children: .combine)
    }
}

/// The conversation: day by day, oldest first, newest last (the composer sits right under it).
struct AgentConversationView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    var row: AgentListRow
    var conversation: AgentConversation? = nil

    var body: some View {
        let convo = conversation ?? model.conversation(of: row.key)
        let hasSends = convo.entries.contains { if case .mine = $0.kind { true } else { false } }
        let receipts = hasSends ? model.conversationReceipts() : nil
        let now = model.now()
        if staticRendering {
            VStack(alignment: .leading, spacing: 0) { lines(convo, now: now, receipts: receipts) }
        } else {
            LazyVStack(alignment: .leading, spacing: 0) { lines(convo, now: now, receipts: receipts) }
        }
    }

    @ViewBuilder private func lines(_ convo: AgentConversation, now: Date, receipts: AgentConversationReceipts?) -> some View {
        if convo.entries.isEmpty {
            Text(convo.clearedCount > 0 ? "All caught up." : "Nothing from \(row.name) yet. Write to it below.")
                .font(.system(size: 13.5)).foregroundStyle(p.dim)
                .padding(.vertical, 8)
        }
        ForEach(Array(convo.entries.enumerated()), id: \.element.id) { i, e in
            if e.root, Self.newDay(convo.entries, i, calendar: model.calendar) {
                DaySeparator(title: AgentHistory.dayTitle(e.ts, now: now, calendar: model.calendar))
                    .padding(.top, i == 0 ? 0 : 10).padding(.bottom, 8)
            }
            let receipt: AgentSendReceipt? = if case .mine(let send) = e.kind { receipts?.receipt(send) } else { nil }
            ConversationLine(model: model, row: row, entry: e, receipt: receipt, selected: model.page.cursor == e.id)
                .padding(.top, i == 0 || e.reply ? 4 : 10)
                .id(e.id)
        }
        if convo.clearedCount > 0 {
            Button { model.toggleCleared(row.key) } label: {
                Text(convo.showsCleared ? "Hide cleared" : "Show cleared (\(convo.clearedCount))")
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(p.faint)
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.top, 10)
            .apHelp(convo.showsCleared ? "Hide what you cleared again" : "What you cleared from \(row.name)'s page, greyed. Only on this Mac.")
        }
    }

    /// A day separator above a thread's first line when its day differs from the last thread's.
    static func newDay(_ entries: [AgentConversationEntry], _ i: Int, calendar: Calendar) -> Bool {
        guard let prev = entries[..<i].last(where: \.root) else { return true }
        return !calendar.isDate(prev.ts, inSameDayAs: entries[i].ts)
    }
}

/// "Today", centred between hairlines.
struct DaySeparator: View {
    @Environment(\.apPalette) private var p
    var title: String
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(p.line).frame(height: 1)
            Text(title).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint).fixedSize()
                .accessibilityAddTraits(.isHeader)
            Rectangle().fill(p.line).frame(height: 1)
        }
    }
}

/// One line: the owner's message (right) or the agent's (left).
struct ConversationLine: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.controlActiveState) private var active
    @Bindable var model: AgentsModel
    var row: AgentListRow
    var entry: AgentConversationEntry
    var receipt: AgentSendReceipt?
    var selected: Bool
    @State private var hover = false

    var body: some View {
        Group {
            if entry.isMine { mine } else { theirs }
        }
        .opacity(entry.cleared ? 0.5 : 1)
        .contentShape(Rectangle())
        .onTapGesture { model.page.cursor = entry.id }
        .onHover { hover = $0 }
        .task(id: unviewedAnswerID) {
            guard !staticRendering, let id = unviewedAnswerID else { return }
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, active == .key else { return }
            model.markSeen(requestID: id)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(accessibilityText))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .modifier(ConversationActions(model: model, row: row, entry: entry))
    }

    private var unviewedAnswerID: String? {
        guard case .answer(let ex) = entry.kind, model.isUnviewed(ex) else { return nil }
        return ex.id
    }

    // MARK: The owner's message

    @ViewBuilder private var mine: some View {
        HStack(alignment: .bottom, spacing: 0) {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 4) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(entry.title.isEmpty ? "Message to \(row.name)" : entry.title)
                        .font(.system(size: 13.5)).foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                    if case .request(let ex) = entry.kind, let item = ex.item {
                        Button { model.openItem(ex) } label: {
                            HStack(spacing: 5) {
                                Image(systemName: item.symbol).font(.system(size: 10.5)).foregroundStyle(p.agents)
                                Text(item.title.isEmpty ? item.kind : item.title)
                                    .font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim).lineLimit(1)
                            }
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card.opacity(0.7)))
                        }
                        .buttonStyle(.plain)
                        .disabled(item.key == nil)
                        .apHelp(item.key == nil ? "The item you handed over." : "The item you handed over. Click to open it in its own tab.")
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(p.agents.opacity(p.isDark ? 0.24 : 0.13)))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(selected ? p.agents.opacity(0.8) : p.agents.opacity(0.18), lineWidth: selected ? 1.5 : 1))
                .apHelp(mineHelp)
                if let receipt { receiptLine(receipt) }
                if case .request(let ex) = entry.kind { requestStatusLine(ex) }
                if case .mail(let u) = entry.kind {
                    Text("Sent from Mail · " + AgentsModel.clock(u.date, now: model.now(), calendar: model.calendar))
                        .font(.system(size: 11)).foregroundStyle(p.faint)
                }
            }
        }
    }

    private var mineHelp: String {
        if let receipt { return receipt.trail(now: model.now(), calendar: model.calendar) }
        if case .request(let ex) = entry.kind {
            return "Sent to \(ex.agentName) · " + AgentsModel.clock(ex.asked, now: model.now(), calendar: model.calendar, includeOlderTime: true)
        }
        return ""
    }

    @ViewBuilder private func requestStatusLine(_ ex: AgentExchange) -> some View {
        switch ex.state {
        case .waiting:
            HStack(spacing: 6) {
                WorkingDots(tint: p.agents, size: 3.5)
                Text("Working… · " + AgentsModel.clock(ex.asked, now: model.now(), calendar: model.calendar))
                    .font(.system(size: 11)).foregroundStyle(p.faint).lineLimit(1)
            }
            .apHelp("\(ex.agentName) is working on what you asked.")
        case .problem(let message):
            let plain = AgentEmailSend.plainProblem(message) ?? message
            HStack(spacing: 6) {
                Text(plain)
                    .font(.system(size: 11)).foregroundStyle(p.overdue).lineLimit(2)
                if model.dispatch != nil {
                    Button("Retry") { model.dispatch?.act(ex.id) }.buttonStyle(.plain)
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(p.agents)
                        .apHelp("Send this request to \(ex.agentName) again")
                }
                if !entry.cleared {
                    Button("Clear") { model.clear(entry) }.buttonStyle(.plain)
                        .font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
                        .apHelp("Take this off \(row.name)'s page (E). Undo brings it back.")
                }
            }
        case .answered, .finished:
            if !entry.hasVisibleAnswer {
                Text(AgentsModel.clock(ex.asked, now: model.now(), calendar: model.calendar))
                    .font(.system(size: 11)).foregroundStyle(p.faint)
            }
        }
    }

    @ViewBuilder private func receiptLine(_ r: AgentSendReceipt) -> some View {
        let s = r.send
        if let text = r.visibleLine(now: model.now(), calendar: model.calendar, answerShown: entry.hasVisibleAnswer) {
            let failed = s.state == .failed || s.state == .uncertain
            HStack(spacing: 6) {
                if r.step == .answered || r.step == .pickedUp || r.step == .read {
                    Image(systemName: r.step == .answered ? "arrowshape.turn.up.left" : r.step == .pickedUp ? "hand.thumbsup" : "eye")
                        .font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.agents.opacity(0.8))
                } else if r.step == .delivered {
                    Image(systemName: "checkmark").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.faint)
                }
                Text(text)
                    .font(.system(size: 11)).foregroundStyle(failed ? p.overdue : p.faint).lineLimit(1)
                switch s.state {
                case .waiting:
                    Button("Undo") { model.email?.undo(s.id) }.buttonStyle(.plain)
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(p.agents)
                        .apHelp("Nothing has gone yet")
                case .failed:
                    Button("Retry") { model.email?.retry(s.id) }.buttonStyle(.plain)
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(p.agents)
                        .apHelp(s.whole == true ? "Sends the same words again, after the same pause" : "Sends it again; after a relaunch its first line comes back in the field")
                    Button("Clear") { model.clear(entry) }.buttonStyle(.plain)
                        .font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
                        .apHelp("Remove this unsent message from \(row.name)'s page (E). Undo brings it back.")
                default: EmptyView()
                }
            }
            .apHelp(r.trail(now: model.now(), calendar: model.calendar))
        }
    }

    // MARK: The agent's line

    @ViewBuilder private var theirs: some View {
        HStack(alignment: .top, spacing: 8) {
            if entry.quiet {
                Image(systemName: entry.correction ? "arrow.uturn.backward" : "circle.fill")
                    .font(.system(size: entry.correction ? 10 : 4.5, weight: .semibold)).foregroundStyle(p.faint)
                    .frame(width: 22, height: 16)
            } else {
                AgentAvatar(spec: model.iconSpec(row), size: 22).padding(.top, 2)
            }
            VStack(alignment: .leading, spacing: 4) {
                if entry.quiet { quietBody } else { bubble }
                actions
                    .opacity(hover || selected ? 1 : 0)
                    .allowsHitTesting(hover || selected)
                    .accessibilityHidden(true)      // VoiceOver has the same as actions on the line
            }
            Spacer(minLength: 56)
        }
    }

    private var quietBody: some View {
        VStack(alignment: .leading, spacing: 3) {
            quietLine
            ForEach(entry.corrections) { c in
                Text("Corrected " + AgentsModel.clock(c.ts, now: model.now(), calendar: model.calendar) + ": " + (c.text ?? c.title))
                    .font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var quietLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(entry.correction ? "Correction: " + entry.title : entry.title)
                .font(.system(size: 12.5)).foregroundStyle(p.dim)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Text(AgentsModel.clock(entry.ts, now: model.now(), calendar: model.calendar))
                .font(.system(size: 11)).foregroundStyle(p.faint).fixedSize()
            if entry.cleared { clearedTag }
        }
        .padding(.vertical, 2)
        .apHelp((entry.text.map { $0 + "\n\n" } ?? "") + (entry.correction
            ? "\(row.name) says an earlier update was not real. Nothing for you to do."
            : "A quiet note from \(row.name): nothing for you to do."))
    }

    private var bubble: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                if case .status(let s) = entry.kind, s.state == .needsYou {
                    Text("Asked you").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.agents).fixedSize()
                }
                if case .answer(let ex) = entry.kind, model.isUnviewed(ex) {
                    Text("New").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.agents).fixedSize()
                }
                Text(entry.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 6)
                if entry.cleared { clearedTag }
                Text(AgentsModel.clock(entry.ts, now: model.now(), calendar: model.calendar))
                    .font(.system(size: 11)).foregroundStyle(p.faint).fixedSize()
            }
            if let text = entry.text { ClippedText(text: text, post: postBody, open: { model.personal?.openURL($0) ?? AgentLinkOpener.open($0) }) }
            if case .answer(let ex) = entry.kind, ex.shortened {
                Text("Shortened to the first \(DispatchCap.text) characters.").font(.system(size: 11.5)).foregroundStyle(p.faint)
                    .apHelp("Counterphase keeps the start of long answers. The whole answer is in \(ex.agentName).")
            }
            ForEach(entry.corrections) { c in
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: "arrow.uturn.backward").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.faint)
                    Text("Corrected " + AgentsModel.clock(c.ts, now: model.now(), calendar: model.calendar) + ": " + (c.text ?? c.title))
                        .font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .apHelp("\(row.name) said this update was not real. Nothing for you to do.")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(selected ? p.agents.opacity(0.8) : p.line, lineWidth: selected ? 1.5 : 1))
        .opacity(entry.corrections.isEmpty ? 1 : 0.8)
    }

    /// A post or Runs API answer body is rendered (paragraphs, lists, links, code); others are plain text.
    private var postBody: Bool {
        switch entry.kind {
        case .post, .answer: true
        default: false
        }
    }

    private var clearedTag: some View {
        Text("Cleared").font(.system(size: 11)).foregroundStyle(p.faint).fixedSize()
            .apHelp("You cleared this. Only on this Mac; \(row.name) isn't told.")
    }

    private var actions: some View {
        HStack(spacing: 12) {
            Button("Copy") { model.copyEntry(entry) }
                .apHelp("Copy this reply (C)")
            Button("Reply") { model.page.cursor = entry.id; model.replyTo(entry, of: row.key) }
                .apHelp(model.emailTarget(row.key) != nil ? "Answer this by email, in its thread (R)" : "Follow up with \(row.name) (R)")
            if case .answer(let ex) = entry.kind, ex.item?.key != nil {
                Button("Open item") { model.openItem(ex) }.apHelp("Open the handed-over item in its own tab")
            }
            if entry.clearable, !entry.cleared {
                Button("Clear") { model.clear(entry) }
                    .apHelp("Take it off \(row.name)'s page (E). Undo brings it back. Only on this Mac; \(row.name) isn't told.")
            }
            if case .mail(let u) = entry.kind {
                Button("Open") { model.openAgentMail?(u.id) }.apHelp("Open this email in Mail")
            }
        }
        .buttonStyle(.plain)
        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.agents)
        .padding(.leading, 4)
    }

    private var accessibilityText: String {
        let who = entry.isMine ? "You" : row.name
        var text = "\(who): \(entry.title)"
        if let t = entry.text { text += ". " + t }
        if let receipt, let line = receipt.visibleLine(now: model.now(), calendar: model.calendar, answerShown: entry.hasVisibleAnswer) {
            text += ". " + line
        }
        if entry.correction { text = "Correction from " + text }
        if entry.cleared { text += ". Cleared" }
        return text
    }
}

/// The keyboard's verbs on a line, for VoiceOver and the actions menu: Copy, Reply, Clear.
private struct ConversationActions: ViewModifier {
    var model: AgentsModel
    var row: AgentListRow
    var entry: AgentConversationEntry

    func body(content: Content) -> some View {
        content
            .accessibilityAction(named: Text("Copy")) { model.copyEntry(entry) }
            .accessibilityAction(named: Text("Reply")) { model.replyTo(entry, of: row.key) }
            .accessibilityAction(named: Text("Clear")) { if entry.clearable { model.clear(entry) } }
    }
}

/// Short text in full; long text clipped to four lines with More.
struct ClippedText: View {
    @Environment(\.apPalette) private var p
    var text: String
    var post: Bool
    var open: (URL) -> Void
    @State private var expanded = false

    static func isLong(_ text: String) -> Bool { text.count > 320 || text.split(whereSeparator: \.isNewline).count > 4 }

    var body: some View {
        let long = Self.isLong(text)
        VStack(alignment: .leading, spacing: 3) {
            Group {
                if post { PostBodyView(blocks: AgentPostBody.parse(text), size: 13, open: open) }
                else { Text(text).font(.system(size: 13)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true) }
            }
            .frame(maxHeight: long && !expanded ? 70 : nil, alignment: .top)
            .clipped()
            .mask {
                // Clipped: the last line fades out rather than being cut through.
                if long && !expanded {
                    LinearGradient(stops: [.init(color: .black, location: 0.6), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
                } else {
                    Rectangle()
                }
            }
            .textSelection(.enabled)
            if long {
                Button(expanded ? "Less" : "More") { expanded.toggle() }.buttonStyle(.plain)
                    .font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.agents)
            }
        }
    }
}
