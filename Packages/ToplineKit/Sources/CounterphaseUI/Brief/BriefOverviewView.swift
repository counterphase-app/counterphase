// The overview card under Ask (Brief/BriefOverview.swift): a quiet violet-tinted note with the wave mark, plain
// prose, a × on hover, and working dots with "Writing your brief…" while the first overview is written. A newer one
// replaces the text in place, with the dots beside the mark meanwhile. In snapshots it shows only when it has text.

import SwiftUI
import CounterphaseCore

struct BriefOverviewCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var model: BriefOverviewModel
    var sources: [BriefModel.OverviewSource] = []
    @State private var hovering = false

    /// Whether the card is drawn at all: never an empty box, and in snapshots only with text.
    static func shows(_ model: BriefOverviewModel, staticRendering: Bool) -> Bool {
        guard model.shows else { return false }
        return !staticRendering || model.text?.isEmpty == false
    }

    var body: some View {
        let writing = model.isWriting && !staticRendering
        let text = model.text.flatMap { $0.isEmpty ? nil : $0 }
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                WaveMark(bars: p.faint, slash: p.voice, cut: false)
                    .frame(width: 13, height: 13)
                    .help(BriefOverviewModel.help)
                Text("AT A GLANCE")
                    .font(.system(size: 10.5, weight: .semibold))
                    .kerning(0.8)
                    .foregroundStyle(p.dim)
                if writing, text != nil {
                    HStack(spacing: 5) {
                        WorkingDots(tint: p.voice, size: 3.5)
                        Text("Updating…").font(.system(size: 11)).foregroundStyle(p.faint)
                    }
                    .padding(.leading, 4)
                }
                Spacer(minLength: 0)
                if !staticRendering {
                    Button { model.dismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(p.faint)
                            .frame(width: 20, height: 20)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .opacity(hovering ? 1 : 0)
                    .apHelp("Hide until the Brief changes")
                    .accessibilityLabel(Text("Hide the overview"))
                }
            }
            if let text, model.textFingerprint != model.dismissed {
                formattedOverview(text)
                    .font(.system(size: 14 * APType.scale))
                    .foregroundStyle(p.ink)
                    .lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .opacity(writing ? 0.55 : 1)
                    .contentTransition(.opacity)
                if !sources.isEmpty {
                    ChipFlow(spacing: 6) {
                        ForEach(sources) { src in
                            Button(action: src.open) {
                                HStack(spacing: 5) {
                                    Image(systemName: src.symbol)
                                        .font(.system(size: 10, weight: .medium))
                                        .foregroundStyle(p.voice)
                                    Text(src.label)
                                        .font(.system(size: 11.5, weight: .medium))
                                        .foregroundStyle(p.dim)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 8).padding(.vertical, 4)
                                .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.voice.opacity(p.isDark ? 0.14 : 0.07)))
                                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.voice.opacity(0.22)))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .apHelp("Open \(src.label)")
                        }
                    }
                    .padding(.top, 4)
                    .opacity(writing ? 0.55 : 1)
                }
            } else if writing {
                HStack(spacing: 8) {
                    WorkingDots(tint: p.voice, size: 4)
                    Text("Writing your brief…").font(.system(size: 13.5)).foregroundStyle(p.dim)
                }
                .padding(.vertical, 2)
            }
        }
        .padding(EdgeInsets(top: 13, leading: 18, bottom: 14, trailing: 14))
        .background(shape.fill(p.card))
        .overlay(alignment: .leading) {
            RoundedRectangle(cornerRadius: 2, style: .continuous)
                .fill(LinearGradient(colors: [ChipHue.amber.color(p), p.voice], startPoint: .top, endPoint: .bottom))
                .frame(width: 3)
                .padding(.vertical, 12)
                .padding(.leading, 6)
        }
        .overlay(shape.strokeBorder(p.line, lineWidth: 1))
        .shadow(color: .black.opacity(p.isDark ? 0.18 : 0.04), radius: 8, y: 2)
        .onHover { h in
            if reduceMotion { hovering = h } else { withAnimation(.easeOut(duration: 0.12)) { hovering = h } }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.text)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("At a glance"))
    }

    @ViewBuilder private func formattedOverview(_ text: String) -> some View {
        let lines = text.components(separatedBy: "\n")
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, raw in
                let line = raw.trimmingCharacters(in: .whitespaces)
                if line.isEmpty {
                    Color.clear.frame(height: 2)
                } else if line.hasPrefix("• ") {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Text("•").foregroundStyle(p.voice.opacity(0.8))
                        Text(Self.inlineBold(String(line.dropFirst(2))))
                    }
                } else {
                    Text(Self.inlineBold(line))
                }
            }
        }
    }

    /// Parses only inline `**bold**` spans into an `AttributedString` (never clickable links or headings).
    private static func inlineBold(_ line: String) -> AttributedString {
        var result = AttributedString()
        let parts = line.components(separatedBy: "**")
        for (i, part) in parts.enumerated() where !part.isEmpty {
            var seg = AttributedString(part)
            if i.isMultiple(of: 2) == false && parts.count > 1 && i < parts.count - 1 {
                seg.inlinePresentationIntent = .stronglyEmphasized
            }
            result.append(seg)
        }
        return result
    }
}
