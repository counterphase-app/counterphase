// R4 "Hand to agent…": choose the agent, a prompt (presets from counterphase.toml or built in), what to include, and
// see exactly what will be passed. "Hand over and open" (⌘↩) saves the file and opens the agent with the prompt filled
// in; the receipt then lists only what happened, with Show file and Open again.

import SwiftUI
import CounterphaseConfig
import CounterphaseCore
import CounterphaseDispatch

public struct HandoverSheet: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var draft: HandoverDraft
    var close: () -> Void

    public init(draft: HandoverDraft, close: @escaping () -> Void) { self.draft = draft; self.close = close }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                Image(systemName: "arrow.up.forward.app").foregroundStyle(p.agents)
                Text("Hand to agent").font(.system(size: 16, weight: .semibold)).foregroundStyle(p.ink)
                Text(draft.item.subject.title).font(.system(size: 13)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            }
            if draft.flagged, let a = draft.safety?.assessment {
                InjectionWarningBanner(assessment: a, line: draft.awaitingConfirm ? HandoverGate.blockedLine : nil)
            }
            targets
            modeRow
            promptField
            includes
            HandoverAttachmentsToggle(attachments: draft.attachments, include: $draft.includeAttachments,
                                      available: draft.takesAttachments, targetLabel: draft.targetLabel, byEmail: draft.emailAgent != nil)
                .disabled(draft.result != nil)
            if !draft.includedThreadTurns.isEmpty { threadTurnsList }
            preview
            if let r = draft.result { HandoverReceiptView(receipt: r) } else { disclosure }
            buttons
        }
        .padding(20)
        .frame(width: 620)
        .background(p.background)
    }

    private var targets: some View {
        SidewaysRow {
            HStack(spacing: 6) {
                // Paired email agents first (Muse, say), then the apps on this Mac, the folder and the clipboard.
                ForEach(draft.emailTargets, id: \.agent) { r in
                    pill(r.name, on: draft.emailAgent == r.agent,
                         help: "Emails \(r.name) at \(r.address) from your account; it answers by email when it checks its mail") {
                        draft.emailAgent = r.agent
                    }
                }
                ForEach(draft.targets) { t in
                    pill(t.label, on: draft.emailAgent == nil && draft.target == t, help: t.help) {
                        draft.emailAgent = nil
                        draft.target = t
                    }
                }
            }
        }
        .disabled(draft.result != nil)
    }

    private func pill(_ title: String, on: Bool, help: String, choose: @escaping () -> Void) -> some View {
        Button(action: choose) {
            Text(title).font(APType.pill).lineLimit(1).fixedSize()
                .foregroundStyle(on ? p.ink : p.text)
                .padding(.horizontal, 11).padding(.vertical, 4)
                .background(Capsule().fill(on ? p.agents.opacity(0.18) : p.card2))
                .overlay(Capsule().strokeBorder(on ? p.agents.opacity(0.5) : p.line))
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var promptField: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Prompt").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                Spacer()
                if !staticRendering {
                    Menu(draft.presetName ?? "Presets") {
                        ForEach(draft.presets, id: \.name) { preset in Button(preset.name) { draft.apply(preset) } }
                    }
                    .menuStyle(.borderlessButton).fixedSize()
                    .help("Saved prompts. Add your own in counterphase.toml under [[handover.presets]].")
                }
            }
            Group {
                if staticRendering { Text(draft.prompt).frame(maxWidth: .infinity, minHeight: 54, alignment: .topLeading) }
                else { TextEditor(text: $draft.prompt).scrollContentBackground(.hidden).frame(height: 64) }
            }
            .font(.system(size: 13))
            .padding(6)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
            .disabled(draft.result != nil)
        }
    }

    private var modeRow: some View {
        HStack(spacing: 8) {
            Text("Mode").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
            InfoHover(text: HandoverMode.settingHelp)
            ChipPicker(options: HandoverMode.allCases.map { ($0, $0.label) },
                       selection: $draft.mode, tint: p.agents, help: { $0.help })
                .fixedSize()
            Spacer(minLength: 0)
        }
        .disabled(draft.result != nil)
    }

    private var threadTurnsList: some View {
        let turns = draft.includedThreadTurns
        return VStack(alignment: .leading, spacing: 3) {
            Text("Earlier messages leaving (\(turns.count)):").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.dim)
            ForEach(Array(turns.prefix(5).enumerated()), id: \.offset) { _, t in
                Text("• \(t.sender.isEmpty ? "Unknown sender" : t.sender) · \(HandoverPacket.stampZone(t.date, .current))")
                    .font(.system(size: 11)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.tail)
            }
            if turns.count > 5 {
                Text("+ \(turns.count - 5) more").font(.system(size: 11)).foregroundStyle(p.faint)
            }
        }
        .help("These earlier messages from the conversation — including your Sent replies — will go inside the untrusted block.")
    }

    private var includes: some View {
        HStack(spacing: 14) {
            Text("Include").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
            toggle("Details", $draft.includes.metadata, help: "Title, sender and recipients, date, link and what Counterphase knows about it")
            toggle("Summary", $draft.includes.summary, help: draft.hasSummary ? "The deep summary" : draft.hasGist ? "The short gist; press S for a deep summary" : "No summary yet; press S to make one")
                .disabled(!draft.hasSummary && !draft.hasGist)
            toggle("Highlights", $draft.includes.highlights, help: "Passages you highlighted in focus reading")
                .disabled(draft.item.highlights.isEmpty)
            toggle("Note", $draft.includes.note, help: "Your own note")
                .disabled(draft.item.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            toggle(HandoverIncludes.bodyLabel(draft.item.subject.kind), $draft.includes.body,
                   help: HandoverIncludes.bodyHelp(draft.item.subject.kind))
                .disabled(!draft.hasBody)
            if !draft.item.thread.isEmpty {
                toggle("Earlier messages", $draft.includes.thread,
                       help: "The \(draft.item.thread.count) earlier messages of this conversation, yours included, oldest first")
            }
            Spacer(minLength: 0)
        }
        .disabled(draft.result != nil)
    }

    private func toggle(_ title: String, _ on: Binding<Bool>, help: String) -> some View {
        Toggle(title, isOn: on).toggleStyle(.checkbox).font(.system(size: 12.5)).fixedSize().help(help)
    }

    private var preview: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("What \(draft.targetLabel) gets").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
            let text = Text(draft.packet).font(.system(size: 11.5, design: .monospaced)).foregroundStyle(p.text)
                .frame(maxWidth: .infinity, alignment: .topLeading).textSelection(.enabled).padding(10)
            Group {
                if staticRendering { text.frame(height: 200, alignment: .top).clipped() } else { ScrollView { text }.frame(height: 200) }
            }
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
        }
    }

    private var disclosure: some View {
        Text(draft.emailRecipient.map { "Emails exactly this to \($0.name) at \($0.address) from your account, after Mail's undo pause." + (draft.attachmentsGo ? " The mail's files go as attachments." : "") }
             ?? (draft.target == .clipboard ? "Copies exactly this. Nothing is sent anywhere."
             : "Saves exactly this in your Hand-overs folder, then opens \(draft.target.label) with a prompt that points to the file. Nothing starts until you press Return there; its own service then sees this content."))
            .font(.system(size: 11.5)).foregroundStyle(p.faint).fixedSize(horizontal: false, vertical: true)
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            if let r = draft.result {
                if let file = r.file { QuietButton(title: "Show file") { draft.revealFile() }.help("Saved as \(file.lastPathComponent). Shows it in Finder.") }
                Spacer()
                if let problem = r.failure {
                    PillButton(problem.action, primary: p.agents) { Task { await draft.fixFolder() } }.fixedSize()
                        .help("Choose the folder again, then hand over")
                } else if draft.canOpenAgain {
                    PillButton("Open again") { draft.openAgain() }.fixedSize()
                        .help("Opens \(draft.target.label) again with the same prompt. Nothing runs until you press Return there.")
                }
                PillButton("Done", key: "esc", action: close).fixedSize().keyboardShortcut(.cancelAction)
            } else {
                Spacer()
                PillButton("Cancel", key: "esc", action: close).fixedSize().keyboardShortcut(.cancelAction)
                PillButton(draft.actionLabel, key: "⌘↩", primary: p.agents) { Task { await draft.handOver() } }
                    .fixedSize()
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .help(draft.awaitingConfirm ? HandoverGate.blockedHelp
                          : draft.emailRecipient.map { "Emails \($0.name) from your account, after Mail's undo pause" } ?? draft.target.help)
            }
        }
    }
}

/// The receipt: one line per step that happened, in order. A fallback or failure is never shown as done.
struct HandoverReceiptView: View {
    @Environment(\.apPalette) private var p
    var receipt: HandoverReceipt

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(receipt.visibleLines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: symbol(line)).font(.system(size: 11, weight: .semibold)).foregroundStyle(color(line))
                        .frame(width: 14)
                    Text(line.text).font(.system(size: 12.5)).foregroundStyle(p.text)
                        .lineLimit(2).truncationMode(.middle).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func symbol(_ l: HandoverReceipt.Line) -> String {
        switch l {
        case .saved: "doc.badge.plus"
        case .opened: "checkmark.circle.fill"
        case .next: "return"
        case .copied: "doc.on.clipboard"
        case .problem: "exclamationmark.circle.fill"
        }
    }

    private func color(_ l: HandoverReceipt.Line) -> Color {
        switch l {
        case .saved, .opened: p.today
        case .next, .copied: p.dim
        case .problem: receipt.status == .failed ? p.overdue : p.dim
        }
    }
}
