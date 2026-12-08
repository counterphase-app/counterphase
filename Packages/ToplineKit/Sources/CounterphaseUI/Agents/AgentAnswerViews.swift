// An answer read in place (docs/proposals/2026-12-04-agents-polish-fable.md, section 2): Latest is the one card on the
// page, with what was asked as a quiet inset, the title, the reply, and the action row at its foot. The same card
// frames a coding agent's latest turn.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

// MARK: - The card

/// Latest's card: `p.card`, a hairline border, the tile radius, 16 pt inside. A new answer draws a hairline in the
/// agents' colour on the card's leading border; the content's inset never moves when it fades.
struct AgentCard<Content: View>: View {
    @Environment(\.apPalette) private var p
    var new = false
    @ViewBuilder var content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
        content
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(shape.fill(p.card))
            .overlay(alignment: .leading) {
                if new { Rectangle().fill(p.agents.opacity(0.75)).frame(width: 3) }
            }
            .clipShape(shape)
            .overlay(shape.strokeBorder(p.line))
    }
}

/// The card's foot: a hairline across, then one line of pills.
struct CardFoot<Content: View>: View {
    @Environment(\.apPalette) private var p
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Rectangle().fill(p.line).frame(height: 1)
            HStack(spacing: 6) { content }
        }
        .padding(.top, 4)
    }
}

// MARK: - An answer, read in place

struct AnswerEntryView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.controlActiveState) private var active
    var model: AgentsModel
    var exchange: AgentExchange
    /// The conversation is narrow: Copy and Open item move into ⋯ (their keys still work).
    var folds = false
    @State private var promptOpen = false

    var body: some View {
        let e = exchange
        let new = model.isUnviewed(e)
        AgentCard(new: new) {
            VStack(alignment: .leading, spacing: 10) {
                // You asked
                VStack(alignment: .leading, spacing: 6) {
                    Text("You asked · \(AgentsModel.clock(e.asked, now: model.now(), includeOlderTime: true))").font(APType.meta).foregroundStyle(p.dim)
                    Text(e.prompt).font(.system(size: 13.5)).foregroundStyle(p.dim).lineLimit(promptOpen ? nil : 4)
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    if !promptOpen, e.prompt.count > 320 || e.prompt.components(separatedBy: "\n").count > 4 {
                        Button("more") { promptOpen = true }.buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents)
                    }
                    if let item = e.item { ItemCard(model: model, exchange: e, item: item) }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
                // The answer
                HStack(spacing: 6) {
                    Text("\(e.agentName) · \(AgentsModel.clock(e.ts, now: model.now(), includeOlderTime: true))").font(APType.meta).foregroundStyle(p.dim)
                    if new { Text("· New").font(APType.meta.weight(.semibold)).foregroundStyle(p.agents).apHelp("New: you haven't read this yet.") }
                }
                .padding(.top, 4)
                if let line = e.line, !line.isEmpty {
                    Text(line).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                if let reply = e.reply {
                    PostBodyView(blocks: AgentPostBody.parse(reply), size: 14, open: { AgentLinkOpener.open($0) })
                        .textSelection(.enabled)
                    if e.shortened {
                        Text("Shortened to the first \(Self.cap) characters.").font(.system(size: 12)).foregroundStyle(p.faint)
                            .apHelp("Counterphase keeps the start of long answers. The whole answer is in \(e.agentName).")
                    }
                } else if e.state == .finished {
                    Text("\(e.agentName) finished without a written answer.").font(.system(size: 13.5)).foregroundStyle(p.dim)
                }
                if let n = model.page.notice { Text(n).font(.system(size: 12)).foregroundStyle(p.dim) }
                if e.hasAnswer { CardFoot { actions(e) } }
            }
        }
        .task(id: e.id) {
            // Seen once it has been on screen in the key window for a second; no "mark as read" control.
            guard !staticRendering, new else { return }
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, active == .key else { return }
            model.markSeen(requestID: e.id)
        }
        .accessibilityElement(children: .contain)
    }

    static var cap: String { DispatchCap.text }

    @ViewBuilder private func actions(_ e: AgentExchange) -> some View {
        if !folds {
            PillButton("Copy", key: "C", compact: false) { model.copy(e) }.fixedSize().apHelp("The answer as text (⌥ for Markdown with your question)")
        }
        PillButton("Follow up…", key: "R", primary: p.agents) { model.followUp(e) }.fixedSize()
            .apHelp("Ask \(e.agentName) again about this, with the same item. \(e.agentName) keeps the earlier exchange.")
        if !folds, e.item?.key != nil {
            PillButton("Open item", key: "O") { model.openItem(e) }.fixedSize().apHelp("The item in its own tab")
        }
        Spacer(minLength: 0)
        if model.isArchived(e) {
            PillButton("Restore", primary: p.agents) { model.restore(requestID: e.id) }
                .apHelp("Back on \(e.agentName)'s page, in its place, as read.")
        } else {
            PillButton("Archive", key: "E") { model.archive(requestID: e.id) }.apHelp("Done reading. The answer stays in \(e.agentName)’s history.")
        }
        if !staticRendering {     // an image render draws a Menu as a placeholder
        Menu {
            if folds {
                Button("Copy") { model.copy(e) }
                if e.item?.key != nil { Button("Open item") { model.openItem(e) } }
            }
            Button("Read later") { model.saveToReadingList(e) }
            Button("Copy with your question") { model.copy(e, withQuestion: true) }
            Button("Mark unread") { model.markNew(requestID: e.id) }
            Divider()
            Button("Delete") { model.delete(requestID: e.id) }
                .help("Removes this answer and its History line from this Mac. \(e.agentName) keeps its own copy.")
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim).frame(width: 24, height: 24)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .apHelp("More")
        }
    }
}

enum DispatchCap {
    static var text: String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "en_GB")
        return f.string(from: NSNumber(value: AgentExchange.replyCap)) ?? "\(AgentExchange.replyCap)"
    }
}

/// The item the request was about: kind icon, title, sender, date. Click opens it in its own tab.
struct ItemCard: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var exchange: AgentExchange
    var item: ExchangeItem

    var body: some View {
        Button { model.openItem(exchange) } label: {
            HStack(spacing: 8) {
                Image(systemName: item.symbol).font(.system(size: 12)).foregroundStyle(p.agents)
                Text([item.title.isEmpty ? "Untitled" : item.title, item.author, item.date].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.text).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(item.key == nil)
        .apHelp(item.key == nil ? "The item you handed over." : "The item you handed over. Click to open it in its own tab.")
    }
}

/// A coding agent's finished turn, in the same card: the chat's title in full, the project and time, the line, the
/// last three plain log steps (the rule-written verbs, never transcript text), then Open in <app>. The conversation
/// stays in its app.
struct CodingEntryView: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var status: AgentStatus

    var body: some View {
        let app = Self.app(status)
        let line = Self.line(status, model: model)
        let steps = Self.steps(status)
        AgentCard {
            VStack(alignment: .leading, spacing: 8) {
                Text(status.ownTitle).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                Text(Self.meta(status, model: model)).font(APType.meta).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                if let line {
                    Text(line).font(.system(size: 13.5)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        .apHelp(model.statusHelp(status))
                }
                if let q = status.question {
                    Text(q).font(.system(size: 13.5)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                }
                if !steps.isEmpty {
                    Text(steps.joined(separator: " · ")).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .apHelp("The last steps in its log, in plain words.")
                }
                CardFoot {
                    if model.canOpen(status) {
                        PillButton("Open in \(app)", icon: .open, key: "O", compact: false) { model.open(status) }
                            .apHelp("Counterphase shows where the work stands; the conversation stays in \(app).")
                    }
                    if let pr = status.pullRequest { CategoryChip("PR \(pr)", hue: .teal).fixedSize() }
                    Spacer(minLength: 0)
                    if [.replied, .done].contains(status.state) {
                        PillButton("Archive", key: "E") { model.archive(turn: status) }
                            .apHelp(model.archiveHelp(status.agent) + " Its own Mark done in \(app) is separate.")
                    }
                }
            }
        }
    }

    static func app(_ s: AgentStatus) -> String { s.host == .terminal ? s.agent : s.host?.name ?? s.agent }

    /// "garden-planner · frost-dates · Opus 5.5 · 12:41": under the agent's own header, so its model, not its name.
    static func meta(_ s: AgentStatus, model: AgentsModel) -> String {
        [s.whereLabel, s.modelName ?? "", AgentsModel.clock(s.ts, now: model.now())].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// The model's line in full, else the state's plain word ("Finished", "Stopped early"); nil when it repeats the title.
    static func line(_ s: AgentStatus, model: AgentsModel) -> String? {
        let l = s.summary.map(AgentUpdateLine.unclipped) ?? s.detail
        return l.isEmpty || l == s.ownTitle ? nil : l
    }

    /// The last three distinct plain steps from its log ("Running tests · Editing FrostTable.swift · Pushing changes").
    static func steps(_ s: AgentStatus) -> [String] {
        let plain = s.tail.compactMap(AgentActivityText.clean).map(AgentUpdateLine.unclipped)
        let folded = plain.reduce(into: [String]()) { out, l in if out.last != l { out.append(l) } }
        return Array(folded.suffix(3))
    }
}
