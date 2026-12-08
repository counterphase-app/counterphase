// The Brief's section Clear on screen (Brief/BriefClear.swift): a quiet "Clear" that appears beside a header on hover,
// the same on right-click, and the warm all-clear line when nothing is left (Brief/BriefAllClear.swift).

import SwiftUI

/// A section header with Clear on hover and on right-click; `trailing` sits after it (the "+" beside Today).
struct ClearableHeader<Header: View, Trailing: View>: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: BriefModel
    var section: BriefClearSection
    @ViewBuilder var header: Header
    @ViewBuilder var trailing: Trailing
    @State private var hover = false

    var body: some View {
        let can = model.canClear(section) && !staticRendering
        HStack(spacing: 4) {
            header
            if can {
                Button { model.clear(section) } label: {
                    Text("Clear").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Capsule().fill(p.card2.opacity(hover ? 1 : 0)))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .opacity(hover ? 1 : 0)
                .allowsHitTesting(hover)
                .apHelp(section.help)
                .accessibilityLabel(Text("Clear"))
                .accessibilityHint(Text(section.help))
            }
            trailing
        }
        .onHover { hover = $0 }
        .contextMenu {
            if can { Button("Clear") { model.clear(section) }.help(section.help) }
        }
    }
}

extension ClearableHeader where Trailing == EmptyView {
    init(model: BriefModel, section: BriefClearSection, @ViewBuilder header: () -> Header) {
        self.model = model; self.section = section; self.header = header(); self.trailing = EmptyView()
    }
}

/// Nothing left: one warm line, centred, with a small symbol in a calm colour.
struct BriefAllClearView: View {
    @Environment(\.apPalette) private var p
    var line: BriefAllClearLine

    var body: some View {
        let tint = line.hue.color(p)
        VStack(spacing: 10) {
            Image(systemName: line.symbol)
                .font(.system(size: 17, weight: .regular))
                .foregroundStyle(tint)
                .frame(width: 40, height: 40)
                .background(Circle().fill(tint.opacity(0.14)))
                .accessibilityHidden(true)
            Text("All clear").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
                .textCase(.uppercase).kerning(0.6)
            VStack(spacing: 4) {
                Text("Did you know?").font(.system(size: 12)).foregroundStyle(p.dim)
                Text(line.text)
                    .font(.system(size: 13)).foregroundStyle(p.ink.opacity(0.8))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 380)
            }
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .accessibilityElement(children: .combine)
        .apHelp("Nothing on the Brief needs you: no events, mail, picks or agent requests. New things show here as they arrive")
    }
}
