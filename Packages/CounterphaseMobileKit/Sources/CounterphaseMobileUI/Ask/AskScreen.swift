// The orb's field (UX spec §2.3, plan §3.5): one field, three outcomes, guessed as you type and shown in one glass capsule
// that says what Return will do. Slice 2 carries out Add only: parsed on the phone, written with EventKit, Undo for five
// seconds, offline and with the Mac asleep. Ask and Send show their capsule, and say they arrive with the connection.

import SwiftUI
import CounterphaseCore
import CounterphaseMobileCore

struct AskScreen: View {
    @Environment(\.companionPalette) private var p
    @Bindable var model: CompanionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScreenHeader(title: "Ask", line: "Ask, add or hand off. Type, and Counterphase says what Return will do.", model: model)
            if model.query.trimmingCharacters(in: .whitespaces).isEmpty {
                suggestions
            } else {
                preview
            }
            if !model.added.isEmpty {
                Text("Added from here").font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.dim)
                    .padding(.top, 26).padding(.bottom, 8)
                VStack(spacing: 0) {
                    ForEach(Array(model.added.enumerated()), id: \.element.id) { i, a in
                        if i > 0 { Divider().overlay(p.line) }
                        HStack(spacing: 10) {
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(p.today)
                            Text(a.title).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(1)
                            Spacer(minLength: 6)
                            Text(a.when).font(CompanionType.numerals).foregroundStyle(p.faint)
                        }
                        .padding(.horizontal, 14).padding(.vertical, 12)
                    }
                }
                .companionCard(p, padding: 0)
            }
            if let notice = model.notice, model.tab == .ask {
                Text(notice).font(CompanionType.meta).foregroundStyle(p.overdue).padding(.top, 12)
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// What Return will do with the line, as words: the parsed event or reminder, or why it waits.
    private var preview: some View {
        let outcome = model.outcome
        return VStack(alignment: .leading, spacing: 8) {
            switch outcome {
            case .add:
                if let d = model.addDraft {
                    Label(d.kind == .event ? "New event" : "New reminder", systemImage: d.kind == .event ? "calendar" : "checklist")
                        .font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.today)
                    Text(d.title).font(CompanionType.title).foregroundStyle(p.ink)
                    Text(d.capsule(now: model.now(), calendar: model.calendar).replacingOccurrences(of: "Add event · ", with: "")
                        .replacingOccurrences(of: "Add reminder · ", with: ""))
                        .font(CompanionType.body).foregroundStyle(p.text)
                    Text(model.mode == .demo ? "Demo: added to the sample calendar, not yours."
                                             : "Added to Calendar on this iPhone. Works offline and with your Mac asleep.")
                        .font(CompanionType.meta).foregroundStyle(p.dim)
                } else {
                    Text("Add a day or a time, like “lunch with Jordan Friday 1pm”.").font(CompanionType.voice).foregroundStyle(p.dim)
                }
            case .ask:
                Label("A question for your Mac", systemImage: "sparkles").font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.voice)
                Text("Your Mac will answer from your mail, feeds and agents once the connection is on. Asking from iPhone arrives in a later update.")
                    .font(CompanionType.voice).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            case .send:
                Label("A job for an agent", systemImage: "person.2").font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.agents)
                Text("Handing work to an agent from iPhone arrives in a later update.")
                    .font(CompanionType.voice).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .companionCard(p, padding: 16)
        .padding(.top, 20)
        .animation(.smooth(duration: 0.25), value: outcome)
    }

    private var suggestions: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Try").font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.dim).padding(.top, 22)
            ForEach(Self.examples, id: \.text) { ex in
                Button {
                    model.query = ex.text
                    model.queryChanged()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: ex.symbol).foregroundStyle(ex.tint(p)).frame(width: 22)
                        Text(ex.text).font(CompanionType.voice).foregroundStyle(p.text).multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                    }
                    .companionCard(p, padding: 14)
                }
                .buttonStyle(PressableCardStyle())
            }
        }
    }

    struct Example {
        var text: String
        var symbol: String
        var tint: (CompanionPalette) -> Color
    }

    static let examples = [
        Example(text: "lunch with Jordan Friday 1pm", symbol: "calendar.badge.plus", tint: { $0.today }),
        Example(text: "remind me to renew the bike insurance tonight", symbol: "checklist", tint: { $0.today }),
        Example(text: "what did Priya want about the draft?", symbol: "sparkles", tint: { $0.voice }),
        Example(text: "have Hermes summarise this week's newsletters", symbol: "person.2", tint: { $0.agents }),
    ]
}

/// The capsule above the field: what Return will do, tinted by outcome. Tap to cycle when the guess is wrong.
struct AskOutcomeBar: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel

    var body: some View {
        if !model.query.trimmingCharacters(in: .whitespaces).isEmpty {
            let o = model.outcome
            OutcomeCapsule(title: title(o), symbol: symbol(o), tint: tint(o), enabled: o == .add && model.addDraft != nil) {
                withAnimation(.smooth(duration: 0.25)) { model.cycleOutcome() }
            }
            .padding(.bottom, 8)
            .transition(.scale(scale: 0.9).combined(with: .opacity))
        }
    }

    private func title(_ o: AskOutcome) -> String {
        switch o {
        case .add: model.addDraft?.capsule(now: model.now(), calendar: model.calendar) ?? "Add"
        case .ask: "Ask your Mac"
        case .send: "Send to an agent"
        }
    }

    private func symbol(_ o: AskOutcome) -> String {
        switch o {
        case .add: "calendar.badge.plus"
        case .ask: "sparkles"
        case .send: "arrow.up.circle"
        }
    }

    private func tint(_ o: AskOutcome) -> Color {
        switch o {
        case .add: p.today
        case .ask: p.voice
        case .send: p.agents
        }
    }
}
