// The Agents tab, read-only until slice 6 (UX spec §3.3): who is waiting on you first, then what is running in one line
// each, then today's finished work, collapsed. The status mark has its own shape for each state, so colour is never the
// only signal. The bottom accessory pill (AgentAccessory) shows the first waiting question, else the newest run.

import SwiftUI
import CounterphaseSync
import CounterphaseMobileCore

struct AgentsScreen: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel
    @State private var finishedOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScreenHeader(title: "Agents", line: agentsLine, model: model)
            if model.agents == nil, model.waitingQuestions.isEmpty {
                Text(model.mode == .waitingForKey ? "Your agents appear here once your Mac is connected."
                                                  : "No agent is running or waiting.")
                    .font(CompanionType.voice).foregroundStyle(p.dim)
                    .companionCard(p)
                    .padding(.top, 18)
            }
            if !model.waitingQuestions.isEmpty {
                group("Waiting on you")
                VStack(spacing: 10) {
                    ForEach(model.waitingQuestions) { q in
                        if let line = model.answered[q.id] {
                            AnsweredRow(line: line, tint: p.agents).transition(.blurReplace)
                        } else {
                            QuestionCard(question: q, model: model).transition(.blurReplace)
                        }
                    }
                }
            }
            let runs = (model.agents?.runs ?? []).filter { $0.state == .running || $0.state == .waiting }
            if !runs.isEmpty {
                group("Running")
                VStack(spacing: 0) {
                    ForEach(Array(runs.enumerated()), id: \.element.id) { i, r in
                        if i > 0 { Divider().overlay(p.line) }
                        RunRow(run: r, model: model)
                    }
                }
                .companionCard(p, padding: 0)
            }
            let finished = model.agents?.finished ?? []
            if !finished.isEmpty {
                DisclosureGroup(isExpanded: $finishedOpen) {
                    VStack(spacing: 0) {
                        ForEach(Array(finished.enumerated()), id: \.element.id) { i, r in
                            if i > 0 { Divider().overlay(p.line) }
                            RunRow(run: r, model: model)
                        }
                    }
                    .companionCard(p, padding: 0)
                    .padding(.top, 8)
                } label: {
                    Text("Finished today (\(finished.count))").font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.dim)
                }
                .tint(p.dim)
                .padding(.top, 22)
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.smooth(duration: 0.35), value: model.answered)
    }

    private var agentsLine: String {
        let running = (model.agents?.runs ?? []).filter { $0.state == .running }.count
        let waiting = model.waitingCount
        var parts: [String] = []
        if waiting > 0 { parts.append("\(Headline.count(waiting, capital: true)) waiting on you") }
        if running > 0 { parts.append("\(Headline.count(running, capital: parts.isEmpty)) running") }
        return parts.isEmpty ? "All quiet." : parts.joined(separator: ", ") + "."
    }

    private func group(_ title: String) -> some View {
        Text(title).font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.dim)
            .padding(.top, 22).padding(.bottom, 8)
            .accessibilityAddTraits(.isHeader)
    }
}

/// One running or finished run in one line: the mark, the agent and its model, what it is doing, and for how long.
struct RunRow: View {
    @Environment(\.companionPalette) private var p
    let run: AgentRunCard
    let model: CompanionModel

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            AgentPulse(state: run.state).padding(.top, 3)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 7) {
                    Text(run.agent).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(1)
                    if !run.model.isEmpty { ModelBadge(model: run.model) }
                    Spacer(minLength: 6)
                    if run.state == .running {
                        TimelineView(.everyMinute) { _ in
                            Text(model.waited(since: run.started)).font(CompanionType.numerals).foregroundStyle(p.faint)
                        }
                    } else {
                        Text(model.clock(run.updated)).font(CompanionType.numerals).foregroundStyle(p.faint)
                    }
                }
                Text(run.step.isEmpty ? run.title : run.step).font(CompanionType.voice).foregroundStyle(p.dim)
                    .lineLimit(2)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .accessibilityElement(children: .combine)
    }
}

/// The status mark, 10 pt (UX spec §3.3): waiting is a solid dot with an amber ring that breathes; running an indigo
/// ring that turns; finished a check; failed a cross. Each state has its own shape.
struct AgentPulse: View {
    @Environment(\.companionPalette) private var p
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let state: AgentRunCard.State

    var body: some View {
        Group {
            switch state {
            case .waiting:
                Circle().fill(p.agents).frame(width: 9, height: 9)
                    .padding(3)
                    .overlay(Circle().stroke(p.mail, lineWidth: 2))
                    .phaseAnimator(reduceMotion ? [1.0] : [1.0, 0.55]) { v, phase in v.opacity(phase) } animation: { _ in
                        .easeInOut(duration: 1.2)
                    }
            case .running:
                Circle().trim(from: 0, to: 0.72)
                    .stroke(p.agents, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .frame(width: 12, height: 12)
                    .keyframeAnimator(initialValue: 0.0, repeating: !reduceMotion) { v, angle in
                        v.rotationEffect(.degrees(angle))
                    } keyframes: { _ in
                        LinearKeyframe(reduceMotion ? 0 : 360, duration: 1.6)
                    }
            case .finished:
                Image(systemName: "checkmark").font(CompanionType.tiny).foregroundStyle(p.faint)
            case .failed, .unknown:
                Image(systemName: "xmark").font(CompanionType.tiny).foregroundStyle(p.overdue)
            }
        }
        .frame(width: 15, height: 15)
        .accessibilityLabel(label)
    }

    private var label: String {
        switch state {
        case .waiting: "Waiting on you"
        case .running: "Running"
        case .finished: "Finished"
        case .failed, .unknown: "Stopped"
        }
    }
}

/// The bottom accessory (UX spec §2.2), in the place Music keeps its mini player. Expanded: "● Codex is waiting · 4 m ·
/// Open". Inline (tab bar minimised): the mark, the name and the time.
struct AgentAccessory: View {
    @Environment(\.companionPalette) private var p
    #if os(iOS)
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    #endif
    let model: CompanionModel

    var body: some View {
        if let live = model.liveAgent {
            HStack(spacing: 8) {
                AgentPulse(state: live.waiting ? .waiting : .running)
                Text(live.agent).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(1)
                if !inline {
                    Text(live.waiting ? "is waiting" : live.line).font(CompanionType.voice).foregroundStyle(p.dim).lineLimit(1)
                }
                TimelineView(.everyMinute) { _ in
                    Text(model.waited(since: live.since)).font(CompanionType.numerals).foregroundStyle(live.waiting ? p.mail : p.faint)
                }
                Spacer(minLength: 4)
                if !inline {
                    Button("Open") { model.tab = .agents }
                        .font(CompanionType.button)
                        .foregroundStyle(p.agents)
                        .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .contentShape(Rectangle())
            .onTapGesture { model.tab = .agents }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
        }
    }

    private var inline: Bool {
        #if os(iOS)
        placement == .inline
        #else
        false
        #endif
    }
}
