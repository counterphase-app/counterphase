// The "early beta, use at your own risk" line (3 December 2026, public release prep). Shown once on onboarding's last
// step and in the About panel; the longer wording lives on hover and in README.md → Disclaimer.

import AppKit
import SwiftUI

public enum BetaNotice {
    public static let line = "Early beta, provided as is. Use at your own risk."
    public static let detail = "Counterphase is a personal project, provided as is, without warranty. AI summaries and suggestions can be wrong; check anything important. You are responsible for what you send and to whom."
    public static let licenceHelp = "MIT licence: free to use, change and share, with no warranty. Opens on GitHub."
    /// The licence in the public repository. Update if the repository is published under another name (docs/publishing.md).
    public static let licenceURL = URL(string: "https://github.com/counterphase-app/counterphase/blob/main/LICENSE")!
    public static let supportURL = URL(string: "https://buymeacoffee.com/marcpuricelli")!
}

/// One quiet line with a link to the licence; the full disclaimer on hover.
struct BetaNoticeLine: View {
    @Environment(\.apPalette) private var p

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "info.circle").font(.system(size: 11.5)).foregroundStyle(p.dim)
            Text(BetaNotice.line).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
                .help(BetaNotice.detail)
            Link("Licence", destination: BetaNotice.licenceURL).font(.system(size: 12))
                .help(BetaNotice.licenceHelp)
        }
        .fixedSize()
    }
}

/// The standard About panel with the beta line and the licence link as its credits.
public enum AboutPanel {
    @MainActor public static func show() {
        let body = NSFont.systemFont(ofSize: NSFont.smallSystemFontSize)
        let centred = NSMutableParagraphStyle()
        centred.alignment = .center
        let credits = NSMutableAttributedString(string: BetaNotice.line + "\n", attributes: [
            .font: body, .foregroundColor: NSColor.secondaryLabelColor, .paragraphStyle: centred, .toolTip: BetaNotice.detail,
        ])
        credits.append(NSAttributedString(string: "Licence (MIT)", attributes: [
            .font: body, .link: BetaNotice.licenceURL, .paragraphStyle: centred, .toolTip: BetaNotice.licenceHelp,
        ]))
        NSApp.activate()
        NSApp.orderFrontStandardAboutPanel(options: [.credits: credits])
    }
}
