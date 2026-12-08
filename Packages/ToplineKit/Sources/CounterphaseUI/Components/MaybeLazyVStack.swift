// A column that is lazy in the window and eager for snapshots (final review, 3 December 2026). Lazy: rows out of
// sight are neither built nor laid out on each frame of a resize. Snapshots render once, with no scroll view, so they
// keep a plain stack and draw every row.

import SwiftUI

struct MaybeLazyVStack<Content: View>: View {
    var lazy: Bool
    var alignment: HorizontalAlignment = .leading
    var spacing: CGFloat? = 0
    @ViewBuilder var content: Content

    var body: some View {
        if lazy {
            LazyVStack(alignment: alignment, spacing: spacing) { content }
        } else {
            VStack(alignment: alignment, spacing: spacing) { content }
        }
    }
}
