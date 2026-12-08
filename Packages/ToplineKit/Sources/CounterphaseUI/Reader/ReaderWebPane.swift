// The in-app browser for a link clicked in a mail or a feed article (3 December 2026): a thin bar (the page's host,
// Open in browser, Back) over the feed's `ArticleWebView` (nothing kept, no pop-ups, no autoplay; links to other sites,
// ⌘-click and the link menu's Open in browser go to the default browser). Esc goes back.

import SwiftUI

struct ReaderWebPane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.colorScheme) private var scheme
    @Environment(\.apDarkStyle) private var darkStyle
    var url: URL
    /// "Back to mail", "Back to summary".
    var backTitle: String
    var tint: Color
    var itemKey: String? = nil
    var darkStore: ReaderDarkModeStore = .shared
    var back: () -> Void
    var openInBrowser: (URL) -> Void
    /// Where the page is now (it may have moved on from `url`).
    @State private var current: URL?

    var body: some View {
        let shown = current ?? url
        let effectiveKey = itemKey ?? "web:\(url.absoluteString)"
        let dark = darkStore.isDark(for: effectiveKey, systemIsDark: scheme == .dark)
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "globe").font(.system(size: 11, weight: .medium)).foregroundStyle(p.faint).accessibilityHidden(true)
                Text(ReaderLinks.host(shown)).font(APType.meta).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                    .help(shown.absoluteString)
                Spacer(minLength: 8)
                ReaderDarkToggle(store: darkStore, itemKey: effectiveKey, compact: true)
                PillButton("Open in browser", symbol: "safari", help: "Open this page in your default browser") { openInBrowser(shown) }
                    .fixedSize()
                PillButton(backTitle, symbol: "xmark", key: "⎋", primary: tint, help: "Close the page and go back (Esc)") { back() }
                    .fixedSize()
            }
            .padding(EdgeInsets(top: 8, leading: 26, bottom: 8, trailing: 26))
            Rectangle().fill(p.line).frame(height: 1)
            ArticleWebView(url: url, darkMode: dark, darkStyle: darkStyle, openExternally: { openInBrowser($0) }, landed: { current = $0 })
                .id(url)
        }
        .onChange(of: url) { current = nil }
        .onExitCommand(perform: back)
    }
}
