// The row checkmark (3 December 2026). Marc: "A quick way to dismiss items directly in the list, like a checkmark."
// Every Mail and Feeds row has one, shown on hover and on the selected row; it sits in the place of the row's time
// (or in a card's empty top corner), so nothing moves when it appears. Mail: Archive, or Delete (moves to Trash) per
// Settings → Mail → Checkmark. Feeds: Archive. Undo as for E.

import SwiftUI
import CounterphaseCore

/// What a mail row's checkmark does (Settings → Mail → Checkmark).
public enum MailCheckmark: String, Codable, Sendable, CaseIterable, Hashable {
    case archive, delete

    public var title: String {
        switch self {
        case .archive: "Archive"
        case .delete: "Delete (moves to Trash)"
        }
    }

    public var action: MailAction { self == .archive ? .archive : .delete }

    /// The hover text.
    public var help: String {
        switch self {
        case .archive: "Done · Archive it (E). Z undoes"
        case .delete: "Done · Move it to Trash. Z undoes"
        }
    }

    public static func titled(_ title: String) -> MailCheckmark? { allCases.first { $0.title == title } }
}

/// The Feeds row checkmark's hover text.
public enum FeedCheckmark {
    public static let help = "Done · Archive it (E). Z undoes"
}

/// The checkmark itself: invisible and not clickable until `visible`, so the row keeps its layout.
struct RowCheckmark: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var visible: Bool
    var tint: Color
    var help: String
    var action: () -> Void

    static let size: CGFloat = 20

    var body: some View {
        Button(action: action) {
            Image(systemName: hover ? "checkmark.circle.fill" : "checkmark.circle")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(hover ? tint : p.dim)
                .frame(width: Self.size, height: Self.size)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text("Done"))
        .accessibilityHint(Text(help))
        .opacity(visible ? 1 : 0)
        .allowsHitTesting(visible)
        .accessibilityHidden(!visible)
    }
}

extension View {
    /// The row's time, replaced by the checkmark while the row is hovered or selected (same width or more: no shift).
    func checkmarkInPlace(_ visible: Bool, tint: Color, help: String, action: @escaping () -> Void) -> some View {
        ZStack(alignment: .trailing) {
            self.opacity(visible ? 0 : 1)
            RowCheckmark(visible: visible, tint: tint, help: help, action: action)
        }
    }
}
