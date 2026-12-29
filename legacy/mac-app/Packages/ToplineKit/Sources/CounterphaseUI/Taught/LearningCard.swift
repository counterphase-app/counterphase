// The "Learning" card at the top of Settings → What Counterphase learnt (7 December 2026, Option A of
// docs/proposals/2026-12-07-learning-progress-fable.md): one row per area (Mail, Feeds, Brief, Agents, Writing) with a
// dot in the area's colour (filled in use, hollow listening, none when nothing yet), what Counterphase now does
// differently, the counts behind it in a quieter line, and what is counted on hover. Read-only; a row opens its detail
// (its rules, or Noticed) lower on the page, and Writing opens Settings → You.

import SwiftUI
import CounterphaseCore

struct LearningCard: View {
    @Environment(\.apPalette) private var p
    var counts: LearningCounts
    var open: (LearningArea) -> Void = { _ in }

    var body: some View {
        GuidedCard {
            HStack(spacing: 6) {
                GuidedHeading(LearningCopy.title)
                Image(systemName: "info.circle").font(.system(size: 12)).foregroundStyle(p.faint)
                    .apHelp(LearningCopy.help)
                    .accessibilityLabel(Text(LearningCopy.help))
                Spacer(minLength: 0)
            }
            VStack(alignment: .leading, spacing: 4) {
                ForEach(LearningCopy.lines(counts), id: \.area) { row($0) }
            }
            HStack(spacing: 5) {
                Image(systemName: "lock").font(.system(size: 10)).accessibilityHidden(true)
                Text(LearningCopy.privacy).font(.system(size: 11.5))
            }
            .foregroundStyle(p.faint)
            .apHelp(LearningCopy.privacyHelp)
            .accessibilityElement(children: .combine)
            .accessibilityHint(Text(LearningCopy.privacyHelp))
        }
    }

    private func colour(_ a: LearningArea) -> Color {
        switch a {
        case .mail: p.mail
        case .feeds: p.world
        case .brief: p.today
        case .agents: p.agents
        case .ask, .writing: p.voice
        }
    }

    @ViewBuilder private func dot(_ l: LearningLine) -> some View {
        let c = colour(l.area)
        switch l.state {
        case .inUse: Circle().fill(c).frame(width: 8, height: 8)
        case .listening: Circle().strokeBorder(c, lineWidth: 1.5).frame(width: 8, height: 8)
        case .notStarted: Color.clear.frame(width: 8, height: 8)
        }
    }

    private func row(_ l: LearningLine) -> some View {
        Button { open(l.area) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                dot(l).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                Text(l.area.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                    .frame(width: 62, alignment: .leading)
                VStack(alignment: .leading, spacing: 2) {
                    Text(l.text).font(.system(size: 13, weight: l.state == .inUse ? .medium : .regular))
                        .foregroundStyle(l.state == .notStarted ? p.faint : l.state == .inUse ? p.text : p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                    ForEach(l.detail, id: \.self) { d in
                        Text(d).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint.opacity(0.7))
                    .accessibilityHidden(true)
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .apHelp(LearningCopy.help(l.area))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(([l.area.title, Self.spoken(l.state), l.text] + l.detail).joined(separator: ", ")))
        .accessibilityHint(Text(LearningCopy.help(l.area)))
        .accessibilityAddTraits(.isLink)
    }

    static func spoken(_ s: LearningState) -> String {
        switch s {
        case .inUse: "in use"
        case .listening: "listening"
        case .notStarted: "not started"
        }
    }
}
