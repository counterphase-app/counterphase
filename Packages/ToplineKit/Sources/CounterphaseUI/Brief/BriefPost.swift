// To process: each new mail reads like a post (who, what they sent, what Counterphase says, what you can do),
// then a "Still to do" line, plus the Tune field that opens under any card.

import SwiftUI
import CounterphaseCore
import CounterphaseModels

struct BriefMailPost: View {
    @Environment(\.apPalette) private var p
    @Environment(\.knowledgeActions) private var knowledge
    @Environment(\.favouriteSender) private var favourite
    @Environment(\.teach) private var teach
    var commands = ItemCommandEnvironment()
    @Bindable var model: BriefModel
    var item: MailItem
    /// R4: "Reported by Hermes" when a personal agent's item merged into this mail, or a result for it.
    var agentLine: String? = nil

    /// R2-B: the smart pill and overflow inside the callout.
    private var smart: AnyView? {
        guard let actions = model.insights[item.id]?.actions, !actions.isEmpty else { return nil }
        let model = model, item = item
        let shown = Binding(get: { model.overflowID == item.id }, set: { model.overflowID = $0 ? item.id : nil })
        return AnyView(SmartActionRow(actions: actions, overflowShown: shown) { a in model.overflowID = nil; model.runSmart(a, item) })
    }

    private var commandList: ItemCommandList { BriefCardCommands.list(item, model: model, services: commands.services) }

    /// T: Tell Counterphase… (the shared composer once teaching is on; else the card's own line).
    private func tell(_ card: BriefCard) {
        if let teach { teach.begin(item) } else { model.tune(card.id) }
    }

    var body: some View {
        let card = BriefCard.mail(item)
        let indent = APLayout.cardIndent
        // To process is the Brief's Needs you: lifted, as Mail's Matters now (7 December 2026).
        ContentCard(selected: model.selectedID == card.id, level: .lifted, edge: true, padding: ContentCard<EmptyView>.liftedPadding) {
            VStack(alignment: .leading, spacing: 0) {
                SenderLine(item: item, clock: model.mailClock, detail: nil, chip: model.insights[item.id]?.chip,
                           accountBadge: model.mailAccounts.badge(for: item.account), showsRequest: false)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.subject).font(APType.liftedSubject).foregroundStyle(p.ink).lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                    if item.summary.isEmpty, !item.snippet.isEmpty {
                        Text(item.snippet).font(APType.snippet).foregroundStyle(p.text).lineSpacing(6).lineLimit(3)
                    }
                    if let agentLine {
                        Label(agentLine, systemImage: "sparkles").font(.system(size: 12)).foregroundStyle(p.agents).lineLimit(1)
                            .help("One of your personal agents mentioned this mail; it is shown once, here")
                    }
                }
                .padding(.top, 12)
                .padding(.leading, indent)
                if !item.summary.isEmpty || !item.why.isEmpty || smart != nil {
                    VoiceCallout(summary: item.summary, why: item.why, trust: model.insights[item.id]?.trust, smart: smart)
                        .padding(.top, 12)
                        .padding(.leading, indent)
                }
                if !item.files.isEmpty {
                    BriefAttachmentPills(model: model, msgID: item.id, files: item.files)
                        .padding(.top, 10)
                        .padding(.leading, indent)
                }
                VStack(spacing: 0) {
                    Rectangle().fill(p.line).frame(height: 1)
                    HStack(spacing: 6) {
                        // One list for the card (`BriefCardCommands`): the suggested action leads, Hand to agent sits
                        // right of the divider with the other Counterphase verbs, feedback at the right end.
                        let subject = model.subject(for: card)
                        let anchor = "brief:" + card.id
                        ActionBar(commandList, thumbs: FeedbackMenu.thumbs(subject, anchor: anchor, center: model.taught, marked: model.marked(card)))
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if model.taught == nil { TunePill { tell(card) }.fixedSize() }
                    }
                    .padding(.top, 10)
                    FeedbackBarSlot(anchor: "brief:" + card.id).padding(.top, 8)
                }
                .padding(.top, 12)
                .padding(.leading, indent)
                if model.tuningID == card.id {
                    TuneField(model: model, card: card).padding(.top, 12).padding(.leading, indent)
                }
                // Hand to agent on the card itself: the composer, where the request stands, the answer.
                HandoverSlot(.mail(item), insets: EdgeInsets(top: 12, leading: indent, bottom: 0, trailing: 0))
            }
        }
        .contentShape(Rectangle())
        .onTapGesture(count: 2) { model.open(card.id) }
        .onTapGesture { model.select(card.id) }
        .modifier(BriefMailDragSource(item: item))
        // The complete menu from the same list, then Move to….
        .contextMenu {
            ItemCommandMenu(commandList) { BriefMailMoveMenu(item: item, model: model) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(item.unread ? "Unread. " : "")\(item.from): \(item.subject)"))
        .accessibilityAction(named: Text("Move to Worth reading")) { _ = model.moveMailCard(item, to: .worthReading) }
        .accessibilityAction(named: Text("Move to Held back")) { _ = model.moveMailCard(item, to: .heldBack) }
    }
}

/// The quiet violet "Tell Counterphase…" pill (it was Tune, on F, until 7 December 2026): no fill, Counterphase's colour.
struct TunePill: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                APIconView(icon: .tune, size: 14, color: p.voice)
                Text(ActionCommand.teach.title).font(APType.pill)
                Text("T").font(APType.key).opacity(0.55)
            }
            .foregroundStyle(p.voice)
            .padding(.horizontal, 11).padding(.vertical, 4)
            .background(Capsule().fill(hover ? p.voiceBackground : .clear))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp("Tell Counterphase about mail like this (T)")
        .accessibilityLabel(ActionCommand.teach.title)
        .accessibilityHint("Tell Counterphase about items like this. Key T")
    }
}

/// T: one line under the card. Return stores the text as a `refine` event; Escape closes.
struct TuneField: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: BriefModel
    var card: BriefCard
    @FocusState private var focused: Bool

    var body: some View {
        let scope = card.tuneScope
        VStack(alignment: .leading, spacing: 0) {
            Group {
                if staticRendering {
                    Text(model.tuneText.isEmpty ? "Tell Counterphase about \(scope.label)…" : model.tuneText)
                        .foregroundStyle(model.tuneText.isEmpty ? p.faint : p.ink)
                } else {
                    TextField("Tell Counterphase about \(scope.label)…", text: $model.tuneText)
                        .textFieldStyle(.plain)
                        .foregroundStyle(p.ink)
                        .focused($focused)
                        .onSubmit { model.submitTune() }
                        .onKeyPress(.escape) { model.closeTune(); return .handled }
                        .onAppear { focused = true }
                        .accessibilityLabel("Tune: tell Counterphase about \(scope.label)")
                }
            }
            .font(.system(size: 14))
            .padding(.top, 2).padding(.bottom, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 6) {
                if card.mail != nil {
                    TuneButton(title: "More like this") { model.teachFromTune(.teachMatters) }
                    TuneButton(title: "Not for the Brief") { model.teachFromTune(.teachNotMatters) }
                }
                Text(card.mail != nil ? "Buttons change the selection now; text is kept for the next model update."
                                      : "Kept as a note for this category.")
                    .font(.system(size: 12)).foregroundStyle(p.faint)
                    .padding(.horizontal, 4)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 10).padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card2))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.voiceLine, lineWidth: 1))
    }
}

struct TuneButton: View {
    @Environment(\.apPalette) private var p
    var title: String
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.text)
                .padding(.horizontal, 10).padding(.vertical, 3)
                .background(Capsule().fill(p.card))
                .overlay(Capsule().strokeBorder(p.line))
                .fixedSize()
        }
        .buttonStyle(.plain)
    }
}

/// "Still to do · N": open requests and pins of any age, one line that leads to Mail.
struct StillToDoLine: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var count: Int
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Circle().fill(ChipHue.amber.color(p)).frame(width: 9, height: 9)
                Text("Still to do · \(count)").font(APType.groupLabel).foregroundStyle(p.ink).fixedSize()
                Text("Open requests and pins, in Mail").font(APType.peek).foregroundStyle(p.faint).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(hover ? p.dim : p.faint)
            }
            .padding(.vertical, 11).padding(.horizontal, 16)
            .contentShape(Rectangle())
            .rowSurface(RowShape(kind: .solo), selected: false, palette: p)
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .accessibilityLabel(Text("Still to do, \(count) in Mail"))
    }
}

/// Your agents and Out there, until they are connected: a quiet line each, never an empty box.
struct QuietSectionLine: View {
    @Environment(\.apPalette) private var p
    var symbol: String
    var title: String
    var note: String
    var tint: Color

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(tint)
                .frame(width: 26, height: 26)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(tint.opacity(0.14)))
            Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.text).fixedSize()
            Text(note).font(.system(size: 13)).foregroundStyle(p.faint).lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
    }
}

/// A new source is being fetched for the first time: working dots and "Adding Fernwood Notes…". Goes when it lands.
struct BriefAddingLine: View {
    @Environment(\.apPalette) private var p
    var text: String

    var body: some View {
        HStack(spacing: 8) {
            WorkingDots(tint: p.faint, size: 4)
            Text(text).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(text)
    }
}

/// Neither agents nor feeds set up: one quiet line at the bottom, "Connect agents or feeds in Settings", each word
/// opening its Settings pane.
struct BriefSetupLine: View {
    @Environment(\.apPalette) private var p
    var open: (@MainActor (SettingsPane) -> Void)?

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "sparkles").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.agents)
                .padding(.trailing, 4)
            Text("Connect").foregroundStyle(p.faint)
            SetupLink(title: "agents", tint: p.agents, help: "Settings › Agents: the agents you use and what they can share") {
                open?(.agents)
            }
            Text("or").foregroundStyle(p.faint)
            SetupLink(title: "feeds", tint: p.world, help: "Settings › Feeds: sites, newsletters and podcasts worth your time") {
                open?(.social)
            }
            Text("in Settings").foregroundStyle(p.faint)
        }
        .font(.system(size: 13))
        .lineLimit(1)
        .padding(.horizontal, 4)
    }
}

private struct SetupLink: View {
    var title: String
    var tint: Color
    var help: String
    var action: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            Text(title).foregroundStyle(tint).underline(hover).fixedSize()
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(help)
    }
}
