// T3 Code follow-ups from the Agents pane (10 December 2026). A T3 Code session's detail pins a small composer that
// sends the owner's next message to the same thread, the way T3 Code's own `t3 thread send` does: one
// `orchestration.dispatchCommand` carrying `message.dispatch` with `queue_after_active`, so a busy thread takes it as
// its next turn and nothing is interrupted (T3Reply.swift). It uses the Allow replies key (Settings → Agents → T3 Code);
// without that key the dock shows one quiet line and a Settings button instead.

import SwiftUI
import CounterphaseCore

extension AgentsModel {
    /// Whether T3 Code follow-ups can be sent from here (Allow replies holds a key and T3 Code's folder is granted).
    var canSendT3FollowUps: Bool { t3Replier?.send != nil }

    /// Sends a follow-up to a T3 Code thread; returns the line to show and whether the composer should clear.
    func sendT3FollowUp(thread: String, text: String) async -> (line: String, sent: Bool) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return ("", false) }
        guard let send = t3Replier?.send else {
            return ("Turn on Allow replies in Settings → Agents → T3 Code to send from here.", false)
        }
        let outcome = await send(thread, trimmed)
        let result = Self.t3FollowUpLine(outcome)
        if result.sent { await refresh() }
        return result
    }

    /// The owner's words for each outcome of a follow-up. Pure.
    static func t3FollowUpLine(_ outcome: T3ReplyOutcome) -> (line: String, sent: Bool) {
        switch outcome {
        case .accepted: ("Sent to T3 Code. It runs after any turn in progress.", true)
        case .gone: ("This thread has ended in T3 Code. Open it there to continue.", false)
        case .notRunning: ("T3 Code isn't running. Open it, then send again.", false)
        case .unauthorised: ("T3 Code refused the key. Turn Allow replies on again in Settings → Agents → T3 Code.", false)
        case .refused(let why): ("T3 Code didn't take it: \(why)", false)
        case .unclear: ("Not sure it arrived. Check T3 Code before sending again.", false)
        }
    }
}

/// The dock under a T3 Code session: a follow-up field and Send, or the setup line when replies are off.
struct T3FollowUpDock: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var status: AgentStatus
    var cols: AgentsPageLayout.Columns

    @State private var draft = ""
    @State private var sending = false
    @State private var feedback: String?
    @State private var feedbackIsError = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(p.line).frame(height: 1)
            VStack(alignment: .leading, spacing: 6) {
                if model.canSendT3FollowUps {
                    composer
                } else {
                    setupLine
                }
                if let feedback {
                    Text(feedback)
                        .font(.system(size: 11.5))
                        .foregroundStyle(feedbackIsError ? p.overdue : p.dim)
                        .lineLimit(2)
                        .padding(.leading, 2)
                }
            }
            .frame(width: cols.conversation, alignment: .leading)
            .padding(.horizontal, cols.padding)
            .padding(.top, 12).padding(.bottom, 14)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .background(p.background)
        .onChange(of: status.thread) { _, _ in draft = ""; feedback = nil; sending = false }
    }

    private var canSend: Bool { !sending && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: "arrowshape.turn.up.right")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(p.agents)
                Text("Following up in \(status.line.isEmpty ? "this thread" : status.line)")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(p.dim)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(Capsule().fill(p.agents.opacity(p.isDark ? 0.16 : 0.08)))
            .overlay(Capsule().strokeBorder(p.agents.opacity(0.3), lineWidth: 1))
            .apHelp("Sent to this T3 Code thread. A busy thread takes it as its next turn; nothing running is interrupted.")

            HStack(alignment: .bottom, spacing: 8) {
                TextField("Message T3 Code…", text: $draft, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13))
                    .foregroundStyle(p.ink)
                    .lineLimit(1...6)
                    .focused($focused)
                    .disabled(sending)
                    .onSubmit(send)
                    .padding(.horizontal, 12).padding(.vertical, 9)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(focused ? p.agents.opacity(0.5) : p.line, lineWidth: 1))
                if sending {
                    WorkingDots(tint: p.agents, size: 4)
                        .frame(width: 44, height: 32)
                } else {
                    PillButton("Send", primary: canSend ? p.agents : nil, compact: true, action: send)
                        .disabled(!canSend)
                        .opacity(canSend ? 1 : 0.55)
                        .padding(.bottom, 6)
                }
            }
        }
    }

    private var setupLine: some View {
        HStack(spacing: 8) {
            Image(systemName: "key")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(p.faint)
            Text("To follow up from here, turn on Allow replies in Settings → Agents → T3 Code.")
                .font(.system(size: 12))
                .foregroundStyle(p.dim)
                .lineLimit(2)
            Spacer(minLength: 8)
            if let open = model.openSettings {
                PillButton("Settings…", compact: true, action: open)
            }
        }
    }

    private func send() {
        guard canSend else { return }
        let text = draft
        let thread = status.thread
        sending = true
        feedback = nil
        Task {
            let result = await model.sendT3FollowUp(thread: thread, text: text)
            // The owner may have switched sessions while it went: leave that session's composer alone.
            guard thread == status.thread else { return }
            sending = false
            feedback = result.line.isEmpty ? nil : result.line
            feedbackIsError = !result.sent
            if result.sent { draft = "" }
        }
    }
}
