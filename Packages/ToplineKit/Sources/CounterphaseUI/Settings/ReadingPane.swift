// Settings → Reading (3 December 2026): where a link clicked in a mail or a feed article opens. Counterphase (the
// in-app browser over the reader, Esc to go back) is the default; ⌘-click always opens the default browser.

import SwiftUI

struct ReadingPane: View {
    var tint: Color

    static let info = "Links in a mail or a feed article open only when you click them. In Counterphase, the page shows over the reader with nothing kept (no cookies, no storage); Esc or Back goes back. ⌘-click always opens your default browser, and right-click a link to choose."

    var body: some View {
        GuidedTitle(symbol: "book", title: "Reading", subtitle: "How links in mail and articles open.", tint: tint)
        ReadingLinksCard(tint: tint)
    }
}

struct ReadingLinksCard: View {
    @AppStorage(ReaderLinkSetting.key) private var opening = LinkOpening.counterphase.rawValue
    var tint: Color

    var body: some View {
        GuidedCard {
            InfoHeading("Links", info: ReadingPane.info, tint: tint)
            GuidedSwitchRow("Open links in Counterphase",
                            note: "Off: links open in your default browser. ⌘-click opens your default browser either way.",
                            on: Binding(get: { opening != LinkOpening.browser.rawValue },
                                        set: { opening = ($0 ? LinkOpening.counterphase : .browser).rawValue }))
        }
    }
}
