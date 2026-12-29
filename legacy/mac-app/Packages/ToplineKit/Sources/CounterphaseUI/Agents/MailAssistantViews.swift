// Personal agents that email: a card per assistant and an ask card under Needs you and on the Brief. Short titles; the
// explanations sit on hover. Reply opens Mail's own reply box. Assistants are added in one place: Settings → Agents →
// Add an agent… (Settings/AddAgentSheet.swift).

import SwiftUI
import CounterphaseCore

/// One assistant: its newest update (subject and reply preview), its conversation history capped at 50 with Show more,
/// Open and Reply, and its settings.
struct MailAssistantCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: MailAssistantsModel
    var assistant: MailAssistant
    var now: Date

    var body: some View {
        let updates = model.history(of: assistant)
        let allCaughtUp = !updates.isEmpty && !updates.contains(where: \.asks) && !updates.contains(where: { $0.item.inbox && $0.item.unread })
        ContentCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    AgentAvatar(spec: assistant.iconSpec, size: 30)
                    Text(assistant.name).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    CategoryChip("By email", hue: .violet)
                        .apHelp("Counterphase knows \(assistant.name) by the address it emails from: \(assistant.senders.joined(separator: ", ")).")
                    Spacer(minLength: 0)
                    if let last = updates.first {
                        Text("Last update " + AgeText.short(last.date, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                    }
                    Menu {
                        Toggle("Show its emails in Mail too", isOn: Binding(get: { assistant.showInMail },
                                                                           set: { model.setShowInMail(assistant.id, $0) }))
                        Divider()
                        Button("Remove \(assistant.name)", role: .destructive) { model.remove(assistant.id) }
                    } label: {
                        Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                            .frame(width: 24, height: 24)
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .apHelp(assistant.showInMail ? "Its emails show here and in Mail" : "Its emails show here, not in Mail. They stay in your mailbox.")
                }
                if allCaughtUp {
                    Text("All caught up.").font(.system(size: 12.5)).foregroundStyle(p.dim)
                        .apHelp("Nothing new waiting from \(assistant.name). Past replies stay in the history below.")
                }
                if let latest = updates.first {
                    MailAssistantUpdateRow(model: model, update: latest, now: now, prominent: true)
                    let earlier = updates.dropFirst()
                    if !earlier.isEmpty {
                        VStack(spacing: 2) {
                            ForEach(Array(earlier)) { u in MailAssistantUpdateRow(model: model, update: u, now: now, prominent: false) }
                        }
                    }
                    if model.hasMoreHistory(of: assistant) {
                        Button("Show more") { model.loadMoreHistory(of: assistant) }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents)
                        .padding(.top, 2)
                    }
                } else {
                    Text("Nothing from it yet. Its emails show here when they arrive.")
                        .font(.system(size: 12.5)).foregroundStyle(p.faint)
                        .apHelp("Counterphase watches for mail from \(assistant.senders.joined(separator: ", ")).")
                }
            }
        }
    }
}

/// One email from an assistant: the subject, its reply preview line, timestamp, Open and Reply. Click opens the full message.
struct MailAssistantUpdateRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var model: MailAssistantsModel
    var update: AssistantUpdate
    var now: Date
    var prominent: Bool

    var body: some View {
        let subject = update.item.subject.isEmpty ? "(no subject)" : update.item.subject
        let preview = update.previewLine
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                if let question = update.question, let asked = update.askedAt {
                    Text("You asked · \(AgentsModel.clock(asked, now: now, includeOlderTime: true))").font(APType.meta).foregroundStyle(p.faint)
                    Text(question).font(APType.row).foregroundStyle(p.dim).lineLimit(2)
                }
                HStack(spacing: 7) {
                    if update.outbound { Text("You asked").font(APType.meta).foregroundStyle(p.faint) }
                    Text(subject)
                        .font(.system(size: prominent ? 13.5 : 13, weight: prominent ? .semibold : .regular))
                        .foregroundStyle(prominent ? p.ink : p.text).lineLimit(1)
                    if update.asks { CategoryChip("Asks you", hue: .amber).apHelp("It asks a question or for your approval. Reply from Mail.") }
                }
                if !preview.isEmpty, preview != subject {
                    Text(preview).font(prominent ? APType.row : .system(size: 12)).foregroundStyle(prominent ? p.text : p.dim).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if hover || prominent {
                HStack(spacing: 4) {
                    PillButton("Open", icon: .open, compact: true) { model.open(update) }
                        .apHelp("Read the full message in Mail")
                    if !update.outbound && (prominent || update.asks) {
                        PillButton("Reply", primary: update.asks ? p.agents : nil, compact: true) { model.reply(update) }
                            .apHelp("Write back in Mail's reply box. Nothing is sent until you send it.")
                    }
                }
                .fixedSize()
            }
            Text(AgentsModel.clock(update.date, now: now, includeOlderTime: true)).font(APType.time.monospacedDigit()).foregroundStyle(p.faint).fixedSize()
        }
        .padding(.vertical, prominent ? 4 : 3)
        .contentShape(Rectangle())
        .onTapGesture { model.open(update) }
        .onHover { hover = $0 }
        .accessibilityAction(named: Text("Open message")) { model.open(update) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(update.assistant.name): \(subject). \(preview)"))
    }
}

/// An assistant asks something: its name, the subject, its one line, Reply (in Mail), Open and Dismiss.
struct AssistantAskCard: View {
    @Environment(\.apPalette) private var p
    var model: MailAssistantsModel
    var update: AssistantUpdate
    var now: Date
    /// The Brief's Agents need you: lifted, as the other cards there.
    var inBrief = false
    /// The Brief: open in Agents (a click or ↩) and a quick reply by email (AgentQuickReply.swift).
    var agents: AgentsModel? = nil
    var openTab: (() -> Void)? = nil
    @State private var hover = false
    @FocusState private var cardFocused: Bool

    var body: some View {
        let status = agents?.assistantStatus(update)
        HStack(alignment: .top, spacing: 12) {
            AgentAvatar(spec: update.assistant.iconSpec, size: 30)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 7) {
                    Circle().fill(p.agents).frame(width: 7, height: 7)
                    Text(update.assistant.name).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    CategoryChip("By email", hue: .violet).apHelp(update.assistant.kind.help)
                    Spacer(minLength: 6)
                    Text(AgeText.short(update.date, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(update.item.subject.isEmpty ? "(no subject)" : update.item.subject)
                        .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(2)
                    if !update.line.isEmpty {
                        Text(update.line).font(APType.row).foregroundStyle(p.text).lineLimit(2)
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.agents.opacity(0.07)))
                .apHelp(update.lineIsSummary ? "Its email, in one line by your summaries model" : "Its subject; open it to read the email")
                HStack(spacing: 6) {
                    Text("Asks you by email").font(APType.chip).foregroundStyle(p.agents).lineLimit(1)
                    Spacer(minLength: 6)
                    PillButton("Reply", primary: p.agents, compact: true) { model.reply(update) }
                        .apHelp("Answer in Mail's reply box. You read it over and send it yourself.")
                    PillButton("Open", icon: .open, compact: true) { model.open(update) }
                        .apHelp("Read the whole email in Mail")
                    PillButton("Dismiss", compact: true) { model.dismiss(update) }
                        .apHelp("Take it off Needs you. The email stays in your mailbox.")
                }
                if inBrief, let agents, let status { BriefQuickReply(model: agents, status: status, active: hover || cardFocused) }
            }
        }
        .padding(.vertical, 12).padding(.horizontal, 14)
        .rowSurface(RowShape(kind: .solo), selected: inBrief && cardFocused, palette: p, level: inBrief ? .lifted : .standard, edge: inBrief, shadow: !inBrief)
        .modifier(BriefCardOpen(enabled: inBrief && agents != nil, focused: $cardFocused, hover: $hover) {
            if let agents, let status { agents.openFromBrief(status) }
            openTab?()
        })
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(update.assistant.name) asks: \(update.item.subject). \(update.line)"))
    }
}
