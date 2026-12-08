// The Brief on the phone (UX spec §1.4, §3.1; plan §3.1): read top to bottom once, and it ends. The greeting and one
// sentence that counts down as cards are answered; Today from the phone's own Calendar; Needs you mail and waiting
// agents, each answerable in one tap; three things from Out there; then "That's everything." When the count reaches
// zero the sky's bloom fades, the sentence becomes "All clear." and the success haptic plays once.
//
// Everything here is read, so it sits on solid cards (never glass). Without the Mac's key, the Brief shows the honest
// waiting card with its recovery steps, and Today still works from the phone.

import SwiftUI
import CounterphaseSync
import CounterphaseMobileCore

public struct BriefScreen: View {
    @Environment(\.companionPalette) private var p
    @Environment(\.dynamicTypeSize) private var typeSize
    var model: CompanionModel

    public init(model: CompanionModel) { self.model = model }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            BriefHeader(model: model)
            TodayStrip(model: model).padding(.top, 18)
            if model.mode == .waitingForKey {
                ConnectCard(model: model).padding(.top, 22)
            } else if let b = model.brief {
                if !b.mail.isEmpty { needsYou(b) }
                if !model.waitingQuestions.isEmpty { agents }
                if !model.outThere.isEmpty { outThere }
                closing(b)
            } else {
                Text("Open Counterphase on your Mac and your Brief will appear here.")
                    .font(CompanionType.voice).foregroundStyle(p.dim)
                    .companionCard(p)
                    .padding(.top, 22)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.smooth(duration: 0.35), value: model.answered)
    }

    // MARK: Sections

    private func heading(_ title: String, _ symbol: String, _ tint: Color, trailing: String = "") -> some View {
        AdaptiveRow {
            HStack(spacing: 8) {
                Image(systemName: symbol).font(CompanionType.section).foregroundStyle(tint)
                Text(title).font(CompanionType.section).foregroundStyle(p.ink)
            }
            if !typeSize.isAccessibilitySize { Spacer(minLength: 8) }
            if !trailing.isEmpty {
                Text(trailing).font(CompanionType.meta).foregroundStyle(p.faint).contentTransition(.numericText())
            }
        }
        .padding(.top, 24)
        .padding(.bottom, 10)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func needsYou(_ b: BriefSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("Needs you", "envelope", p.mail, trailing: model.needsYouCount > 0 ? "\(model.needsYouCount)" : "")
            ForEach(model.briefMail) { m in
                if let line = model.answered[m.id] {
                    AnsweredRow(line: line, tint: p.mail)
                        .transition(.blurReplace)
                } else {
                    BriefMailCard(card: m, model: model)
                        .transition(.blurReplace)
                }
            }
            if b.mailMore > 0 {
                Button { model.tab = .mail } label: {
                    Text("\(b.mailMore) more in Mail").font(CompanionType.meta).foregroundStyle(p.dim)
                }
                .buttonStyle(.plain)
                .padding(.leading, 4)
            }
        }
    }

    private var agents: some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("Your agents", "person.2", p.agents, trailing: model.waitingCount > 0 ? "\(model.waitingCount) waiting" : "")
            ForEach(model.waitingQuestions) { q in
                if let line = model.answered[q.id] {
                    AnsweredRow(line: line, tint: p.agents)
                        .transition(.blurReplace)
                } else {
                    QuestionCard(question: q, model: model)
                        .transition(.blurReplace)
                }
            }
        }
    }

    private var outThere: some View {
        VStack(alignment: .leading, spacing: 0) {
            heading("Out there", "asterisk", p.world)
            if typeSize.isAccessibilitySize {
                VStack(spacing: 10) { ForEach(model.outThere) { OutThereCard(item: $0, wide: true) } }
            } else {
                HStrip {
                    ForEach(model.outThere) { OutThereCard(item: $0, wide: false) }
                    Button { model.tab = .reading } label: {
                        VStack(spacing: 6) {
                            Image(systemName: "arrow.right").font(CompanionType.section)
                            Text("More in Reading").font(CompanionType.meta)
                        }
                        .foregroundStyle(p.world)
                        .frame(width: 96, height: 96)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func closing(_ b: BriefSnapshot) -> some View {
        VStack(spacing: 6) {
            Text("That's everything.").font(CompanionType.voice).foregroundStyle(p.faint)
            HStack(spacing: 6) {
                if b.worthReading > 0 {
                    Button("\(b.worthReading) worth reading") { model.tab = .mail }
                }
                if b.worthReading > 0, b.held > 0 { Text("·") }
                if b.held > 0 {
                    Button("\(b.held) held back") { model.tab = .mail }
                }
            }
            .buttonStyle(.plain)
            .font(CompanionType.meta.weight(.medium))
            .foregroundStyle(p.dim)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 30)
    }
}

// MARK: - Header

/// The greeting, large, on the sky; under it the one sentence that counts down.
struct BriefHeader: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if model.mode == .demo { DemoBadge(model: model).padding(.bottom, 8) }
            Text(model.greeting)
                .font(CompanionType.hero)
                .foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(model.headline)
                .font(CompanionType.headline)
                .foregroundStyle(p.dim)
                .contentTransition(.numericText())
                .animation(.smooth(duration: 0.35), value: model.headline)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 8)
    }
}

/// The demo's mark, at the top of every root while it runs, with the way out.
struct DemoBadge: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel

    var body: some View {
        Menu {
            Text(CompanionMode.demo.line)
            Button("Leave the demo", systemImage: "xmark") { model.endDemo() }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "sparkles")
                Text("Demo · sample data, nothing is sent")
            }
            .font(CompanionType.tiny)
            .foregroundStyle(p.voice)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(p.voice.opacity(0.1), in: Capsule())
        }
        .accessibilityHint("Shows how to leave the demo")
    }
}

// MARK: - Cards

/// A Needs you mail on the Brief: sender, time, subject, Counterphase's line in violet, and up to two reply chips the
/// Mac drafted, plus a pencil. Long-press: Archive, Later.
struct BriefMailCard: View {
    @Environment(\.companionPalette) private var p
    let card: MailCard
    let model: CompanionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            AdaptiveRow {
                HStack(spacing: 8) {
                    Circle().fill(p.mail).frame(width: 7, height: 7)
                    Text(card.from).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(1)
                }
                Spacer(minLength: 0)
                Text(model.clock(card.received)).font(CompanionType.numerals).foregroundStyle(p.faint)
            }
            Text(card.subject).font(CompanionType.voice.weight(.medium)).foregroundStyle(p.text)
                .padding(.top, 6)
                .fixedSize(horizontal: false, vertical: true)
            Text(card.line).font(CompanionType.voice).foregroundStyle(p.voice)
                .padding(.top, 3)
                .fixedSize(horizontal: false, vertical: true)
            if !card.replies.isEmpty {
                ChipRow {
                    ForEach(Array(card.replies.enumerated()), id: \.offset) { i, chip in
                        Button { model.reply(card, with: chip) } label: {
                            Text(chip.label).cardChip(p.mail, strong: i == 0)
                        }
                        .buttonStyle(.plain)
                        .disabled(!model.canAnswer)
                        .accessibilityHint(model.canAnswer ? "Replies with this draft" : "Replies from iPhone arrive in a later update")
                    }
                    Image(systemName: "pencil").quietChip(p)
                        .accessibilityLabel("Write a reply")
                }
                .padding(.top, 12)
            }
        }
        .companionCard(p)
        .contextMenu {
            Button("Archive", systemImage: "archivebox") { model.choose(.archive, card: card) }
            Button("Later", systemImage: "clock") { model.choose(.later, card: card) }
        }
    }
}

/// A waiting agent question: the agent, its model, how long it has waited, the question, and the agent's own choices.
/// Approvals and secret requests never show chips (plan §3.3); they open on the Mac.
struct QuestionCard: View {
    @Environment(\.companionPalette) private var p
    let question: AgentQuestionCard
    let model: CompanionModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            AdaptiveRow {
                HStack(spacing: 8) {
                    AgentPulse(state: .waiting)
                    Text(question.agent).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(1)
                    if !question.model.isEmpty { ModelBadge(model: question.model) }
                }
                Spacer(minLength: 0)
                TimelineView(.everyMinute) { _ in
                    Text("waiting \(model.waited(since: question.asked))").monospacedDigit()
                }
                .font(CompanionType.meta.weight(.semibold))
                .foregroundStyle(p.mail)
                .lineLimit(1)
            }
            Text(question.question).font(CompanionType.body).foregroundStyle(p.ink)
                .padding(.top, 8)
                .fixedSize(horizontal: false, vertical: true)
            ChipRow {
                if question.showsChips {
                    ForEach(Array(question.choices.prefix(3).enumerated()), id: \.offset) { i, choice in
                        Button { model.answer(question, with: choice) } label: {
                            Text(choice).cardChip(p.agents, strong: i == 0)
                        }
                        .buttonStyle(.plain)
                        .disabled(!model.canAnswer)
                    }
                }
                Button { model.tab = .agents } label: { Text("Open").quietChip(p) }
                    .buttonStyle(.plain)
            }
            .padding(.top, 12)
        }
        .companionCard(p)
    }
}

/// A card answered from the phone, collapsed to one line until the Mac's next Brief drops it.
struct AnsweredRow: View {
    @Environment(\.companionPalette) private var p
    let line: String
    let tint: Color

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark").font(CompanionType.button).foregroundStyle(tint)
            Text(line).font(CompanionType.name).foregroundStyle(p.text).lineLimit(1)
            Spacer(minLength: 0)
        }
        .companionCard(p, padding: 12)
    }
}

/// A row of chips that wraps to a column at the largest text sizes (UX spec §1.2).
struct ChipRow<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { content }
            VStack(alignment: .leading, spacing: 8) { content }
        }
    }
}

/// The model's name in a small capsule ("GPT-6.2").
struct ModelBadge: View {
    @Environment(\.companionPalette) private var p
    let model: String

    var body: some View {
        Text(model)
            .font(CompanionType.tiny)
            .foregroundStyle(p.dim)
            .lineLimit(1)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(p.card2, in: Capsule())
            .overlay(Capsule().stroke(p.line, lineWidth: 0.5))
    }
}

/// One of three things from feeds and X: source and time in faint, the title, Counterphase's why in violet.
struct OutThereCard: View {
    @Environment(\.companionPalette) private var p
    let item: ReadingItem
    let wide: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 5) {
                Image(systemName: item.shelf == .x ? "bubble.left" : "asterisk").foregroundStyle(p.world)
                Text(source).lineLimit(1)
            }
            .font(CompanionType.tiny)
            .foregroundStyle(p.faint)
            Text(item.title).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            let why = item.why.isEmpty ? item.gist : item.why
            if !why.isEmpty {
                Text(why).font(CompanionType.meta).foregroundStyle(p.voice).lineLimit(2)
            }
        }
        .frame(width: wide ? nil : 236, alignment: .leading)
        .frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? nil : 96, alignment: .topLeading)
        .companionCard(p, padding: 13)
    }

    private var source: String {
        let base = item.shelf == .x ? ["X via Grok", item.handle].filter { !$0.isEmpty }.joined(separator: " · ") : item.source
        return [base, item.minutes.map { "\($0) min" }].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// One Mail card as Triage and the Mail lanes show it: sender, subject, Counterphase's line in violet.
struct MailCardView: View {
    @Environment(\.companionPalette) private var p
    var card: MailCard

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Circle().fill(dot).frame(width: 8, height: 8)
                Text(card.from).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(1)
                Spacer(minLength: 0)
                if card.needsReply {
                    Text("Reply").font(CompanionType.tiny).foregroundStyle(p.mail)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(p.mail.opacity(0.12), in: Capsule())
                }
            }
            Text(card.subject).font(CompanionType.subject).foregroundStyle(p.ink).lineLimit(2)
            Text(card.line).font(CompanionType.voice).foregroundStyle(p.voice).fixedSize(horizontal: false, vertical: true)
        }
        .companionCard(p)
    }

    private var dot: Color {
        switch card.place {
        case .needsYou: p.mail
        case .worthReading: p.today
        case .held, .unknown: p.faint
        }
    }
}
