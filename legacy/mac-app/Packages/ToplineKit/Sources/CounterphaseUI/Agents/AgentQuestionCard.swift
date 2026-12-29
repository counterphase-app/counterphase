// Agent questions, slice 4 (docs/proposals/2026-12-04-agent-questions-fable.md, section 3): one card for a waiting
// request, in the Needs you place and tint.
//   Choice / Yes–No / Free text: the question in full; options as buttons (choosing never sends), a field for the
//     owner's own words, and Send, live once every question has an answer and a reply route exists.
//   Approval: exactly what it would run, read-only, with Open (approvals stay in the agent's own app this release).
//   Private input: named, never answered; Open only.
//   No reply route (Allow replies off, a terminal session, a clipped question): the question and its options as text,
//     and Open at the question. A button that cannot work is never drawn.
// Keys work only while the card has focus and no text field has the keyboard: 1–9 choose, ↩ sends.
// The question's text is data: nothing in it changes what Counterphase does.

import SwiftUI
import CounterphaseAgentKit
import CounterphaseCore

struct AgentQuestionCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    var status: AgentStatus
    var request: AgentRequest
    /// The Brief: the question and Answer, which opens the card on the Agents page. Never a reply from the Brief.
    var inBrief = false
    /// The Brief's Answer also switches to the Agents page.
    var openTab: (() -> Void)? = nil
    @FocusState private var typing: String?
    @FocusState private var cardFocused: Bool
    @State private var hover = false
    /// A quick reply can answer it (AgentQuickReply.swift): on the Brief, and on the Agents page for an agent answered by
    /// email (no other reply route). Its options are the reply's pills.
    private var quick: Bool { (inBrief || route == nil) && model.quickReplyRoute(status) != nil }

    private var route: ReplyRoute? { inBrief ? nil : model.replyRoute(status, request) }
    private var draft: QuestionDraft { model.draft(for: status, request) }
    private var locked: Bool { model.isReplying(status, request) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            switch request.kind {
            case .question: questions
            case .approval: approval
            case .secret: secret
            }
            if let problem = model.replyProblem(status, request) {
                Text(problem).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.mail).lineLimit(2)
                    .accessibilityLabel(Text("Not sent. \(problem)"))
            }
            if quick { BriefQuickReply(model: model, status: status, active: inBrief ? hover || cardFocused : true, inBrief: inBrief) }
            Rectangle().fill(p.line).frame(height: 1)
            footer
        }
        .padding(.vertical, 12).padding(.horizontal, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .rowSurface(RowShape(kind: .solo), selected: cardFocused, palette: p, level: inBrief ? .lifted : .standard, edge: inBrief, shadow: !inBrief)
        .opacity(locked && !inBrief ? 0.75 : 1)
        .modifier(BriefCardOpen(enabled: inBrief, focused: $cardFocused, hover: $hover, dismiss: { model.dismissFromBrief(status) }) {
            model.showQuestion(status)
            openTab?()
        })
        .focusable(!inBrief && route != nil)
        .focused($cardFocused)
        .focusEffectDisabled()
        .onKeyPress(characters: .decimalDigits, phases: .down) { press in
            guard typing == nil, !locked, let n = Int(press.characters), n >= 1 else { return .ignored }
            return chooseByNumber(n) ? .handled : .ignored
        }
        .onKeyPress(.return, phases: .down) { press in
            guard typing == nil, !press.modifiers.contains(.shift), model.canSend(status, request) else { return .ignored }
            model.send(status, request)
            return .handled
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(accessibility))
    }

    // MARK: Parts

    private var header: some View {
        HStack(spacing: 7) {
            Circle().fill(p.agents).frame(width: 7, height: 7)
            Text(status.ownTitle).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                .layoutPriority(1)
            // Which agent and model, then where and when: "[icon] Claude Code · Opus 5.5 · Homelab · master · asked 16:14".
            AgentAvatar(spec: model.iconSpec(status), size: 14)
            Text(Self.meta(status, request, now: model.now(), calendar: model.calendar))
                .font(APType.meta).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                .apHelp(status.model.map { "\(status.who) (\($0))" } ?? status.who)
            Spacer(minLength: 6)
            Text(kindLabel).font(APType.chip).foregroundStyle(p.agents).lineLimit(1).fixedSize()
                .apHelp(kindHelp)
        }
    }

    /// "Claude Code · Opus 5.5 · Homelab · master · asked 16:14".
    static func meta(_ status: AgentStatus, _ request: AgentRequest, now: Date, calendar: Calendar) -> String {
        [status.who, status.whereLabel, request.asked.map { "asked " + AgentsModel.clock($0, now: now, calendar: calendar) }]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var kindLabel: String { Self.kindLabel(request) }

    static func kindLabel(_ request: AgentRequest) -> String {
        switch request.kind {
        case .question where !request.confirmed: AgentStatus.asksDetail
        case .question: request.questions.count > 1 ? "\(request.questions.count) questions" : "Question"
        case .approval: "Approval"
        case .secret: "Private input"
        }
    }

    private var kindHelp: String {
        switch request.kind {
        case .question where !request.confirmed:
            status.askConfirmed
                ? "\(status.agent)'s last message ends by asking you this. It waits until you answer it in \(openName)."
                : "The end of \(status.agent)'s last message reads like a question. Answer it in \(openName) if it is one."
        case .question: "\(status.agent) is waiting for your answer. It does nothing until you reply."
        case .approval: "\(status.agent) is waiting for your approval. Approve or deny it in \(status.agent)."
        case .secret: "\(status.agent) needs a password or token. Counterphase never handles those."
        }
    }

    @ViewBuilder private var questions: some View {
        ForEach(Array(request.questions.enumerated()), id: \.element.id) { i, q in
            VStack(alignment: .leading, spacing: 8) {
                if let h = q.header, !h.isEmpty, request.questions.count > 1 {
                    Text(h.uppercased()).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(p.dim).tracking(0.4)
                }
                Text(q.text).font(.system(size: 14.5, weight: .medium)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                if route != nil {
                    if !q.options.isEmpty {
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach(Array(q.options.enumerated()), id: \.offset) { j, o in
                                OptionButton(number: i == firstOpenQuestion ? j + 1 : nil, option: o, multi: q.multiSelect,
                                             chosen: draft.isChosen(o.label, in: q), disabled: locked) {
                                    cardFocused = true
                                    model.choose(o.label, question: q, on: status, in: request)
                                }
                            }
                        }
                    }
                    if route?.takesText ?? false { answerField(q) }
                } else if !q.options.isEmpty, !quick {
                    // Read-only: the options as text, with option ids beside labels when present.
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(q.options.enumerated()), id: \.offset) { _, o in
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text("·").foregroundStyle(p.faint)
                                Text(o.label).font(.system(size: 13)).foregroundStyle(p.text)
                                if let id = o.id, !id.isEmpty {
                                    Text(id).font(.system(size: 11, design: .monospaced)).foregroundStyle(p.faint)
                                        .apHelp("Option id sent if chosen: \(id)")
                                }
                                if let d = o.description, !d.isEmpty {
                                    Text(d).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                                }
                            }
                        }
                    }
                }
            }
        }
        if let guess = status.guess, request.questions.isEmpty {
            Text(guess).font(.system(size: 14)).foregroundStyle(p.ink).textSelection(.enabled)
        }
    }

    @ViewBuilder private var approval: some View {
        let a = request.approval
        if inBrief {
            // The Brief: what it wants approved on one line ("Wants to run: ssh m2 'pct list'"), in full on hover.
            Text(request.headline).font(.system(size: 14, weight: .medium)).foregroundStyle(p.ink)
                .lineLimit(1).truncationMode(.tail)
                .apHelp(a.map { $0.prompt.isEmpty ? request.headline : $0.prompt } ?? request.headline)
        } else {
            Text(approvalSentence(a)).font(.system(size: 14, weight: .medium)).foregroundStyle(p.ink)
        }
        if !inBrief, let prompt = a?.prompt, !prompt.isEmpty {
            Text(prompt)
                .font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
                .accessibilityLabel(Text("Command: \(prompt)"))
        }
        let extra = [a?.folder.map { "In " + ($0 as NSString).lastPathComponent + "/" },
                     a?.reason.map { "\(status.agent) says: “\($0)”" }].compactMap { $0 }
        if !extra.isEmpty { Text(extra.joined(separator: " · ")).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(3) }
    }

    private func approvalSentence(_ a: AgentApproval?) -> String {
        guard let a, !a.prompt.isEmpty else { return AgentApprovalLine.unknown + "." }
        switch a.kind {
        case "file-change": return "Wants to change files."
        case "file-read": return "Wants to read files."
        case "web": return "Wants to open a web page."
        case "tool": return "Wants to use a tool."
        case "permission": return "Wants a permission."
        default: return "Wants to run a command."
        }
    }

    @ViewBuilder private var secret: some View {
        Text("\(status.agent) needs private input: \(request.secret?.label ?? "a password or token").")
            .font(.system(size: 14, weight: .medium)).foregroundStyle(p.ink)
        if let r = request.secret?.reason, !r.isEmpty {
            Text("\(status.agent) says: “\(r)”").font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(3)
        }
    }

    private var footer: some View {
        HStack(spacing: 6) {
            if inBrief && request.kind == .question {
                PillButton("Answer", primary: p.agents, compact: true, help: "Open this question on the Agents page") {
                    model.showQuestion(status)
                    openTab?()
                }
            } else if route != nil {
                PillButton("Send", key: "↩", primary: model.canSend(status, request) ? p.agents : nil,
                           help: sendHelp) { model.send(status, request) }
                    .disabled(!model.canSend(status, request))
                    .opacity(model.canSend(status, request) ? 1 : 0.55)
            }
            if model.canOpen(status) {
                let lead = route == nil && (!inBrief || request.kind != .question)
                let verb = request.kind == .approval ? "Approve in" : "Answer in"
                PillButton(lead ? "\(verb) \(openName)" : "Open in \(openName)", icon: .open,
                           primary: lead ? p.agents : nil, compact: true,
                           help: route == nil ? model.openOnlyReason(status, request) : "Open it in \(openName)") {
                    model.selectedID = status.id
                    model.open(status)
                }
            }
            if status.guess != nil, request.questions.first?.id == "guess", !quick {
                PillButton("Copy", compact: true, help: "Copy the question, to answer it in \(openName)") {
                    model.copyText(status.guess ?? "")
                }
            }
            Spacer(minLength: 6)
            PillButton("Dismiss", key: inBrief ? "E" : nil, compact: true,
                       help: "Hide this question. It comes back if the agent asks again. Z undoes it.") {
                inBrief ? model.dismissFromBrief(status) : model.dismiss(status)
            }
        }
    }

    private var openName: String { status.host?.name == "its terminal" ? "the terminal" : (status.host?.name ?? status.agent) }

    private var sendHelp: String {
        guard let route else { return "" }
        if !draft.isComplete(request) { return request.questions.count > 1 ? "Answer each question first" : "Choose an answer or type one first" }
        return "Send your answer to \(route.app). You have 5 seconds to undo."
    }

    /// The first question without an answer: number keys choose among its options.
    private var firstOpenQuestion: Int {
        request.questions.firstIndex { draft.answer($0) == nil && !$0.options.isEmpty } ?? 0
    }

    private func chooseByNumber(_ n: Int) -> Bool {
        guard route != nil, request.questions.indices.contains(firstOpenQuestion) else { return false }
        let q = request.questions[firstOpenQuestion]
        guard q.options.indices.contains(n - 1) else { return false }
        model.choose(q.options[n - 1].label, question: q, on: status, in: request)
        return true
    }

    private var accessibility: String {
        let words = request.questions.map(\.text).joined(separator: " ")
        let opts = request.questions.flatMap(\.options).map(\.label).joined(separator: ", ")
        let state = route == nil ? "Answer it in \(openName)." : (draft.isComplete(request) ? "Ready to send." : "Not answered yet.")
        switch request.kind {
        case .question: return "\(status.agent) asks: \(words). Options: \(opts.isEmpty ? "none" : opts). \(state)"
        case .approval: return "\(status.agent) asks for approval. \(request.approval?.prompt ?? "")"
        case .secret: return "\(status.agent) needs private input. Answer it in \(openName)."
        }
    }

    /// The owner's own words for one question. In screenshots the text is drawn instead of the AppKit field.
    @ViewBuilder private func answerField(_ q: AgentRequestQuestion) -> some View {
        let prompt = q.options.isEmpty ? "Your answer…" : "Or say something else…"
        Group {
            if staticRendering {
                let words = draft.text[q.id] ?? ""
                Text(words.isEmpty ? prompt : words).foregroundStyle(words.isEmpty ? p.faint : p.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                TextField(prompt, text: Binding(get: { draft.text[q.id] ?? "" }, set: { model.type($0, question: q, on: status, in: request) }), axis: .vertical)
                    .textFieldStyle(.plain)
                    .lineLimit(1...4)
                    .focused($typing, equals: q.id)
                    .disabled(locked)
                    .onSubmit { if model.canSend(status, request) { model.send(status, request) } }
            }
        }
        .font(.system(size: 13))
        .padding(.horizontal, 10).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.agents.opacity(0.06)))
        .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
        .accessibilityLabel(Text("Your own answer to: \(q.text)"))
    }
}

/// One option: a number key, the label, its description beside it in faint text. Chosen: a heavy frame.
struct OptionButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var number: Int?
    var option: AgentRequestOption
    var multi: Bool
    var chosen: Bool
    var disabled: Bool
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if multi {
                    Image(systemName: chosen ? "checkmark.square.fill" : "square").font(.system(size: 12)).foregroundStyle(chosen ? p.agents : p.dim)
                }
                if let number, number <= 9 {
                    Text("\(number)").font(.system(size: 10.5, weight: .semibold).monospacedDigit()).foregroundStyle(p.dim)
                        .frame(width: 16, height: 16)
                        .background(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(p.line))
                }
                Text(option.label).font(.system(size: 13, weight: chosen ? .semibold : .medium)).foregroundStyle(p.ink).lineLimit(1)
                if let id = option.id, !id.isEmpty {
                    Text(id)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(p.faint)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(RoundedRectangle(cornerRadius: 4, style: .continuous).fill(p.card2))
                        .lineLimit(1)
                }
                if let d = option.description, !d.isEmpty {
                    Text(d).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
                .fill(chosen ? p.agents.opacity(0.14) : hover ? p.agents.opacity(0.06) : Color.clear))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
                .strokeBorder(chosen ? p.agents : p.line, lineWidth: chosen ? 2 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .onHover { hover = $0 }
        .apHelp(helpText)
        .accessibilityLabel(Text(accessibilityLabel))
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }

    private var helpText: String {
        let idPart = option.id.flatMap { $0.isEmpty ? nil : "Sends option id ‘\($0)’." }
        let descPart = option.description.map { "\(option.label): \($0)." }
        return [descPart, idPart, "Choosing doesn't send; Send does."].compactMap { $0 }.joined(separator: " ")
    }

    private var accessibilityLabel: String {
        let idPart = option.id.flatMap { $0.isEmpty ? nil : "id \($0)" }
        return [option.label, idPart, option.description].compactMap { $0 }.joined(separator: ", ")
    }
}

/// The reply's bar: "Sending to T3 Code…  Undo" for 5 seconds, then "Sent to T3 Code." A failure stays on its card.
struct AgentReplyBar: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var reply: PendingReply

    var body: some View {
        HStack(spacing: 10) {
            if reply.phase == .sent {
                Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.agents)
            } else if case .failed = reply.phase {
                Image(systemName: "exclamationmark.circle").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.mail)
            } else {
                WorkingDots(tint: p.agents, size: 3.5)
            }
            Text(reply.line).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
            Spacer(minLength: 6)
            if reply.canUndo {
                PillButton("Undo", key: "Z", primary: p.agents, compact: true, help: "Nothing has been sent yet. Undo keeps your answer here.") {
                    model.undoReply()
                }
            } else if reply.phase != .sending {
                Button { model.clearReplyBar() } label: {
                    Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim)
                }
                .buttonStyle(.plain).apHelp("Close")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .frame(maxWidth: 420)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line))
        .shadow(color: .black.opacity(p.isDark ? 0.4 : 0.12), radius: 12, y: 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(reply.line))
    }
}
