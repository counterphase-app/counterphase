// The status bar's key hints (command placement, Marc, 7 December 2026): about four or five, for what is open. With a
// reader open, the reader's keys, A among them whenever Ask is available; with the list only, the list's. One style
// everywhere: capitals, "↵ open", "/ search". Each list is most useful first, since a narrow window drops from the end.

import Foundation

public enum FooterHints {
    public typealias Hints = [(String, String)]

    /// What the footer needs to know about the window.
    public struct Context: Equatable, Sendable {
        public var tab: ShellTab
        /// A reader shows an item (Mail, Feeds, the Reading list).
        public var readerOpen: Bool
        /// A asks about the open item.
        public var askable: Bool
        /// The Brief's selected card.
        public var briefCard: BriefCardKind?
        /// Highlights replaces the Reading list.
        public var highlights: Bool
        /// The reader shows a podcast episode that plays here (podcast player §4).
        public var episode: Bool

        public init(tab: ShellTab, readerOpen: Bool = false, askable: Bool = false, briefCard: BriefCardKind? = nil, highlights: Bool = false,
                    episode: Bool = false) {
            self.tab = tab; self.readerOpen = readerOpen; self.askable = askable; self.briefCard = briefCard; self.highlights = highlights
            self.episode = episode
        }
    }

    public enum BriefCardKind: Sendable, Equatable { case mail, reminder, event, other }

    public static func hints(_ c: Context) -> Hints {
        let ask: Hints = c.askable ? [("A", "ask")] : []
        switch c.tab {
        case .mail:
            return c.readerOpen ? [("R", "reply"), ("E", "archive"), ("L", "later")] + ask + [("Esc", "close")] : mailList
        case .social where c.readerOpen && c.episode:
            return episode + [("Q", "listen later")] + ask
        case .saved where c.readerOpen && c.episode && !c.highlights:
            return episode + [("X", "done")] + ask
        case .social:
            return c.readerOpen ? [("E", "archive"), ("Q", "read later"), ("S", "summarise")] + ask + [("Esc", "close")] : feedsList
        case .saved:
            if c.highlights { return highlights }
            return c.readerOpen ? [("X", "done"), ("F", "focus"), ("S", "summarise")] + ask + [("Esc", "close")] : savedList
        case .brief: return brief(card: c.briefCard)
        case .reminders: return agenda
        case .agents: return agents
        }
    }

    /// A podcast episode's page: "P play · ←→ skip · [ ] speed" (podcast player §4).
    public static let episode: Hints = [("P", "play"), ("← →", "skip"), ("[ ]", "speed")]
    public static let mailList: Hints = [("J K", "move"), ("↵", "open"), ("E", "archive"), ("R", "reply"), ("/", "search")]
    public static let feedsList: Hints = [("J K", "move"), ("↵", "open"), ("E", "archive"), ("Q", "read later"), ("/", "search")]
    public static let savedList: Hints = [("J K", "move"), ("↵", "open"), ("X", "done"), ("⌫", "remove"), ("Z", "undo")]
    public static let highlights: Hints = [("J K", "move"), ("↵", "focus"), ("R", "show in Finder"), ("Esc", "back")]
    public static let agenda: Hints = [("J K", "move"), ("← →", "day"), ("X", "done"), ("L", "later"), ("⌘N", "add")]
    public static let agents: Hints = [("J K", "agents"), ("↵", "read"), ("R", "follow up"), ("C", "copy"), ("A", "ask")]

    public static func brief(card: BriefCardKind?) -> Hints {
        switch card {
        case .mail?: [("J K", "move"), ("R", "reply"), ("E", "archive"), ("L", "later"), ("T", "tell")]
        case .reminder?: [("J K", "move"), ("X", "done"), ("L", "later"), ("Space", "details"), ("Z", "undo")]
        case .event?: [("J K", "move"), ("L", "later"), ("Space", "details"), ("T", "tell"), ("Z", "undo")]
        case .other?, nil: [("J K", "move"), ("↵", "open"), ("Space", "details"), ("]", "side panel"), ("Z", "undo")]
        }
    }
}

extension ShellModel {
    var footerContext: FooterHints.Context {
        let readerOpen: Bool = switch tab {
        case .mail: mail.openItem != nil
        case .social: social.openItem != nil
        case .saved: readingList.selected != nil
        default: false
        }
        let card: FooterHints.BriefCardKind? = switch brief.selected {
        case .mail?: .mail
        case .reminder?: .reminder
        case .event?: .event
        case .some: .other
        case nil: nil
        }
        return FooterHints.Context(tab: tab, readerOpen: readerOpen, askable: itemAskAvailable, briefCard: card,
                                   highlights: readingList.showingHighlights, episode: openEpisodePage != nil)
    }
}
