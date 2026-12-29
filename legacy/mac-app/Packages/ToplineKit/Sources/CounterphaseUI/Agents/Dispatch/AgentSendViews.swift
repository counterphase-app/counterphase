// Asking an agent from the Brief (Your agents) and the requests that did not get through on the Agents page. The
// pop-up "Ask an agent" window that used to live here was removed on 6 December 2026: items are handed over in their
// own slot (HandoverSlotViews.swift) and a request without an item is written in the bar on the Agents page.

import SwiftUI
import AppKit
import CounterphaseStore
import CounterphaseDispatch

// MARK: - Brief

/// In Your agents on the Brief: one quiet line that opens a compact composer in its place (a request without an item),
/// then shows where that request stands.
struct BriefSendLine: View {
    @Environment(\.apPalette) private var p
    var model: AgentSendModel
    @State private var hover = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if model.composing != HandoverSlotKey.brief {
                Button { model.compose(nil, slot: HandoverSlotKey.brief) } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "paperplane")
                            .font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.agents)
                            .frame(width: 26, height: 26)
                            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.agents.opacity(0.14)))
                        Text("Ask an agent").font(.system(size: 14, weight: .semibold)).foregroundStyle(hover ? p.ink : p.text).fixedSize()
                        Text(model.connections.isEmpty ? "Claude Code, Codex and others" : model.connections.map(\.name).joined(separator: ", "))
                            .font(.system(size: 13)).foregroundStyle(p.faint).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { hover = $0 }
                .apHelp(model.allowsItemHandover
                        ? "A request to any of your agents, written here. With an item open, Hand to agent (⇧A) sends the item too."
                        : "A request to any of your agents, written here with your own text.")
            }
            HandoverSlot(prompt: HandoverSlotKey.brief)
        }
    }
}

// MARK: - Agents page

/// A request that did not get through, under the agent's Needs you on the Agents page: Retry, Send anyway, Discard.
/// Answers are read in the agent's Latest (AgentAnswerViews.swift), not here.
struct AgentSendRow: View {
    @Environment(\.apPalette) private var p
    var model: AgentSendModel
    var send: DispatchSend

    private var cue: AgentRequestCue { model.cue(send) }

    var body: some View {
        let current = model.connection(send.agent)
        let name = current?.name ?? send.agent
        HStack(alignment: .top, spacing: 10) {
            Text(model.when(send.created)).font(APType.chip.monospacedDigit()).foregroundStyle(p.faint).frame(width: 64, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    AgentAvatar(spec: .plain(key: AgentConnections.key(name), name: name, reach: .runs), size: 16)
                    Text(name).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.agents).fixedSize()
                    Text(send.title).font(APType.row).foregroundStyle(p.text).lineLimit(1)
                    if send.item != nil { Image(systemName: "paperclip").font(.system(size: 10)).foregroundStyle(p.faint) }
                }
                if let reply = send.reply {
                    // Its short line leads (the question until the line is written); the answer opens on the Agents page.
                    HStack(spacing: 6) {
                        Text(model.replyLine(send) ?? AgentExchange.questionTitle(send.title)).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
                        if model.writingLines.contains(send.id) { WorkingDots().help("Writing a short line for its reply…") }
                    }
                    .help(String(reply.prefix(600)))
                } else if cue.inFlight {
                    HStack(spacing: 6) {
                        Text(cue.phase == .sending ? "Sending…" : "\(name) is working on it").font(.system(size: 12)).foregroundStyle(p.dim)
                            .lineLimit(1)
                        WorkingDots(tint: p.agents, size: 4)
                    }
                } else if cue.phase == .couldNotFinish, let problem = cue.problem {
                    Text(problem).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                } else if send.status != .sent, let e = send.error {
                    Text(e).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if send.destinationChanged(current) {
                PillButton("Discard", compact: true) { model.discard(send.id) }
                    .help("Do not send this request")
            }
            if let action = send.action(now: Date(), connection: current) {
                PillButton(action, compact: true) { model.act(send.id) }
                    .help(send.destinationChanged(current) ? "Send it to \(current?.endpoint ?? name) instead" : "")
            }
            Text(send.statusLabel).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(color)
                .lineLimit(1).frame(width: 62)
                .padding(.vertical, 2)
                .background(Capsule().fill(color.opacity(0.12)))
        }
        .padding(.vertical, 8).padding(.horizontal, 14)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(p.line))
        .help(detail(name, current))
        .contextMenu {
            Button("Remove from this list") { model.forget(send.id) }
        }
    }

    private var color: Color {
        switch send.statusLabel {
        case "Sent", "Done": p.today
        case "Sending": p.dim
        default: p.overdue
        }
    }

    private func detail(_ name: String, _ current: DispatchConnection?) -> String {
        var lines = ["To \(name) at \(send.endpoint ?? send.origin)", "Written \(model.when(send.created))"]
        if send.destinationChanged(current), let current { lines.append("\(name) is now at \(current.endpoint)") }
        if let r = send.runStatus { lines.append("Agent says: \(r)") }
        if send.attempts > 1 { lines.append("\(send.attempts) attempts, same request id") }
        if let e = send.error, send.status != .sent { lines.append(e) }
        if let reply = send.reply { lines.append(""); lines.append(String(reply.prefix(600))) }
        return lines.joined(separator: "\n")
    }
}
