// Warm, calm first-load indicator shown in the empty content space of Brief, Mail, and Feeds on cold open
// (never shown during background refreshes once content has landed).

import SwiftUI

struct FirstLoadCard: View {
    @Environment(\.apPalette) private var p
    var tint: Color
    var title: String
    var detail: String

    var body: some View {
        VStack(spacing: 8) {
            WorkingDots(tint: tint, size: 5)
            Text(title)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(p.ink)
            Text(detail)
                .font(.system(size: 12.5))
                .foregroundStyle(p.dim)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 360)
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 26)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
                .fill(p.card.opacity(p.isDark ? 0.65 : 0.8))
        )
        .overlay(
            RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
                .strokeBorder(p.line, lineWidth: 1)
        )
        .accessibilityElement(children: .combine)
    }
}
