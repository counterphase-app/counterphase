// Small marks for the mail services where you pick one (onboarding's Connect, Settings → Accounts) and beside each
// connected address (owner, 3 December 2026: "logos or icons representing the services"). Drawn here, no image
// files: the iCloud cloud (SF Symbol), Gmail's four-colour M, and the Microsoft four squares used for "Sign in with
// Microsoft". They identify the service the reader connects to; nothing suggests the services endorse Counterphase.

import SwiftUI
import CounterphaseMail

struct ProviderMark: View {
    var provider: MailAccount.Provider
    var size: CGFloat = 14

    var body: some View {
        Group {
            switch provider {
            case .icloud:
                Image(systemName: "icloud.fill")
                    .font(.system(size: size * 0.92, weight: .medium))
                    .foregroundStyle(LinearGradient(colors: [Color(hex: 0x5AB8FF), Color(hex: 0x2F7CF6)], startPoint: .top, endPoint: .bottom))
            case .gmail: GmailMark()
            case .outlook: MicrosoftMark()
            case .other:
                Image(systemName: "envelope.fill").font(.system(size: size * 0.8)).foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Gmail's M: blue and green sides, the red fold between them, a deep red and a yellow top corner.
private struct GmailMark: View {
    var body: some View {
        Canvas { ctx, size in
            let w = size.width, h = size.height * 0.76, top = (size.height - h) / 2
            let bar = w * 0.21, r = bar * 0.45
            ctx.fill(Path(roundedRect: CGRect(x: 0, y: top, width: bar, height: h), cornerRadius: r), with: .color(Color(hex: 0x4285F4)))
            ctx.fill(Path(roundedRect: CGRect(x: w - bar, y: top, width: bar, height: h), cornerRadius: r), with: .color(Color(hex: 0x34A853)))
            // The fold: one band from the top of each side down to the middle.
            var v = Path()
            v.move(to: CGPoint(x: bar * 0.5, y: top + bar * 0.5))
            v.addLine(to: CGPoint(x: w / 2, y: top + h * 0.56))
            v.addLine(to: CGPoint(x: w - bar * 0.5, y: top + bar * 0.5))
            ctx.stroke(v, with: .color(Color(hex: 0xEA4335)), style: StrokeStyle(lineWidth: bar, lineCap: .butt, lineJoin: .round))
            // The top corners, the same shape as the sides.
            ctx.fill(Path(roundedRect: CGRect(x: 0, y: top, width: bar, height: bar * 1.25), cornerRadius: r), with: .color(Color(hex: 0xC5221F)))
            ctx.fill(Path(roundedRect: CGRect(x: w - bar, y: top, width: bar, height: bar * 1.25), cornerRadius: r), with: .color(Color(hex: 0xFBBC04)))
        }
    }
}

/// Microsoft's four squares.
private struct MicrosoftMark: View {
    var body: some View {
        GeometryReader { g in
            let gap = g.size.width * 0.08, s = (g.size.width - gap) / 2
            ZStack(alignment: .topLeading) {
                Rectangle().fill(Color(hex: 0xF25022)).frame(width: s, height: s)
                Rectangle().fill(Color(hex: 0x7FBA00)).frame(width: s, height: s).offset(x: s + gap)
                Rectangle().fill(Color(hex: 0x00A4EF)).frame(width: s, height: s).offset(y: s + gap)
                Rectangle().fill(Color(hex: 0xFFB900)).frame(width: s, height: s).offset(x: s + gap, y: s + gap)
            }
        }
        .padding(1)
    }
}
