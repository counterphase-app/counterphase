// One definition per action, so every surface (the mail reader, mail cards, feeds, the Focus toolbar, agents) shows the
// same title, SF Symbol, key and hover text. Brief: docs/briefs/counterphase-triage-actions-live-handoff.md §2.
//
// Keys are the same everywhere: R reply (write back), ⇧R reply all, E archive, P pin, L later, M mark unread (read),
// ⇧M mute, F focus, S summarise, A ask, ⇧S share, ⇧A hand to agent, ⇧T add task, T tell Counterphase, + and − the
// thumbs, ⇧F forward (mail). Refresh is ⌘R. Mute for mail is defined but not shown until the mailbox supports it.

import SwiftUI
import CounterphaseCore

/// Which zone of an `ActionBar` a pill sits in.
public enum ActionGroup: String, Sendable, Hashable {
    /// What you do to the item itself: Reply, Archive, Pin, Later, Open, Save, Mute.
    case item
    /// What Counterphase does with it: Focus, Summarise, Hand to agent, Add task. Voice-tinted, led by the wave mark.
    case counterphase
}

/// A command's fixed look: title, SF Symbol, key and the sentence shown on hover.
public struct ActionCommand: Hashable, Sendable {
    public var id: String
    public var title: String
    public var symbol: String
    public var key: String?
    public var help: String
    public var group: ActionGroup

    public init(_ id: String, _ title: String, symbol: String, key: String?, help: String, group: ActionGroup = .item) {
        self.id = id; self.title = title; self.symbol = symbol; self.key = key; self.help = help; self.group = group
    }

    // MARK: Item verbs

    public static let reply = ActionCommand("reply", "Reply", symbol: "arrowshape.turn.up.left", key: "R",
                                            help: "Write back to the sender")
    public static let replyAll = ActionCommand("replyAll", "Reply all", symbol: "arrowshape.turn.up.left.2", key: "⇧R",
                                               help: "Write back to everyone on this mail")
    /// Mail's `…` and right-click (8 December 2026): opens New message with the mail forwarded, never sends.
    public static let forward = ActionCommand("forward", "Forward", symbol: "arrowshape.turn.up.right", key: "⇧F",
                                              help: "Send this mail on to someone else")
    public static let archive = ActionCommand("archive", "Archive", symbol: "archivebox", key: "E",
                                              help: "Out of the inbox; still in All Mail")
    public static let pin = ActionCommand("pin", "Pin", symbol: "pin", key: "P", help: "Keep it in Still to do until you unpin it")
    public static let unpin = ActionCommand("unpin", "Unpin", symbol: "pin.slash", key: "P", help: "Let it leave Still to do")
    public static let later = ActionCommand("later", "Later", symbol: "clock", key: "L", help: "Hide it until a time you choose")
    /// Track (9 December 2026; docs/proposals/2026-12-09-mail-follow-up-tracking-fable.md): Waiting on a reply, or
    /// Something to do as a linked reminder. Archives the mail, with Undo.
    public static let track = ActionCommand("track", "Track", symbol: "hourglass", key: "W",
                                            help: "Keep track of this: it comes back only if nobody replies")
    /// A tracked mail's pill: reopens the chooser with Stop tracking.
    public static func tracking(_ day: String) -> ActionCommand {
        ActionCommand("track", "Waiting · " + day, symbol: "hourglass", key: "W", help: "Change or stop tracking this")
    }
    /// Mute a feed (Out there). Mail cannot be muted yet.
    public static let mute = ActionCommand("mute", "Mute", symbol: "bell.slash", key: "⇧M", help: "Stop showing more from this source")
    public static let markUnread = ActionCommand("markUnread", "Mark unread", symbol: "envelope.badge", key: "M",
                                                 help: "Show it as new again")
    public static let markRead = ActionCommand("markRead", "Mark read", symbol: "envelope.open", key: "M", help: "Show it as read")
    /// Open: a plain symbol. The arrow out of a box means leaving the app (Open in browser, Mail, Calendar).
    public static let open = ActionCommand("open", "Open", symbol: "doc.text", key: "↩", help: "Open it to read")
    /// File export (B). "Save to knowledge" is the Knowledge collection; this writes a file (7 December 2026 naming).
    public static let save = ActionCommand("save", "Save as Markdown…", symbol: "square.and.arrow.down", key: "B",
                                           help: "Save it as a Markdown file in a folder you choose; it stays here too")

    // MARK: Counterphase verbs

    public static let focus = ActionCommand("focus", "Focus", symbol: "eyeglasses", key: "F",
                                            help: "Read it in Focus: calm text, highlights and a timer", group: .counterphase)
    public static let summarise = ActionCommand("summarise", "Summarise", symbol: "text.alignleft", key: "S",
                                                help: "Summary, key points and section by section, beside the text", group: .counterphase)
    public static let handOver = ActionCommand("handOver", "Hand to agent", symbol: "arrow.up.forward.app", key: "⇧A",
                                               help: "Pass this item to an agent with a prompt. You see exactly what goes", group: .counterphase)
    /// The title names the real destination ("Add to Things"); see `TaskAppsModel.addPill`.
    public static let addTask = ActionCommand("addTask", "Add task", symbol: "checklist", key: "⇧T",
                                              help: "A to-do from this item. You check the title, due day and project before it is added",
                                              group: .counterphase)
    /// Share… (⇧S): a new mail from your own account with a note in your style, the title, link and gist.
    public static let share = ActionCommand("share", "Share…", symbol: "square.and.arrow.up", key: "⇧S",
                                            help: "Send it to someone by email, with a short note written in your style. You check everything before Send",
                                            group: .counterphase)
    public static let highlights = ActionCommand("highlights", "Highlights", symbol: "highlighter", key: "D",
                                                 help: "Your highlights in this text", group: .counterphase)

    /// The pill for this command. `title` replaces the fixed one where it carries a fact ("Add to Things", "Highlights 3").
    public func spec(_ title: String? = nil, key: String?? = .none, primary: Color? = nil, help: String? = nil, disabled: String? = nil,
                     action: @escaping () -> Void) -> PillSpec {
        PillSpec(title ?? self.title, symbol: symbol, key: key ?? self.key, primary: primary, help: help ?? self.help, disabled: disabled,
                 group: group, action: action)
    }
}

/// The thumbs that replace Matters / Does not, Useful / Not useful.
public enum ThumbsCopy {
    /// VoiceOver names for mail.
    public static let raise = "Raise priority"
    public static let lower = "Lower priority"
    /// The keys the handlers use (Mail, Feeds, the Brief): + raises, − lowers. The hover says these, not ⇧I and ⇧U,
    /// which never had handlers (7 December 2026).
    public static let upKey = "+"
    public static let downKey = "−"
}

/// Which thumb shows filled for a mail: the one just given (while the scope chips show), or a mark that still decides
/// its place ("You marked this…", "You said mail like this…").
public enum FeedbackMark {
    public static func direction(_ item: MailItem, prompt: MailViewModel.FeedbackPrompt?) -> FeedbackDirection? {
        if let prompt, prompt.itemID == item.id { return prompt.direction }
        let why = item.why
        if why.hasPrefix("You marked this as not mattering") || why.hasPrefix("You marked this not important")
            || why.hasPrefix(KindWeights.downWhy) { return .down }
        if why.hasPrefix("You marked this as mattering") || why.hasPrefix("You marked this important")
            || why.hasPrefix(KindWeights.upWhy) { return .up }
        return nil
    }
}

/// Focus only where it helps (Marc, 2 December 2026): newsletters, articles and long reads. Decided from the item's
/// category and lane, its length and its article structure. Never for a short personal mail; still on `…` and F for any.
public enum FocusOffer {
    /// Words from which any mail counts as a long read.
    public static let longRead = 600
    /// Words an article-shaped mail (headings, "view in browser") needs before Focus is worth it.
    public static let articleMin = 250

    /// What the rule looks at, without the text itself.
    public struct Facts: Equatable, Sendable {
        public var category: MailCategory
        public var lane: Lane
        public var kind: ItemKind
        public var bulk: Bool
        /// Nil while the body has not been fetched: then only the category and lane decide.
        public var words: Int?
        public var headings: Int
        public var viewInBrowser: Bool
        public init(category: MailCategory, lane: Lane, kind: ItemKind = .people, bulk: Bool = false, words: Int? = nil,
                    headings: Int = 0, viewInBrowser: Bool = false) {
            self.category = category; self.lane = lane; self.kind = kind; self.bulk = bulk; self.words = words
            self.headings = headings; self.viewInBrowser = viewInBrowser
        }
    }

    public static func offered(_ f: Facts) -> Bool {
        if f.category == .newsletter || f.lane == .worthReading { return true }
        guard let words = f.words else { return false }
        if words >= longRead { return true }
        if f.category == .promotion { return false }
        let structured = f.headings >= 2 || f.viewInBrowser
        return structured && words >= articleMin
    }

    /// The facts of a mail, from its body when it has been fetched.
    public static func facts(_ item: MailItem, html: String?) -> Facts {
        var f = Facts(category: item.category, lane: item.lane, kind: item.kind, bulk: item.bulk)
        guard let html, !html.isEmpty else { return f }
        let text = MessageBodyPolicy.plainText(html)
        f.words = text.split(whereSeparator: { $0.isWhitespace }).count
        f.headings = count(#"<h[1-3][\s>]"#, in: html)
        f.viewInBrowser = count(#"(?i)view (it |this (email |mail )?)?(in (your |a |the )?browser|online)|read (it )?online|web version"#,
                                in: html) > 0
        return f
    }

    public static func offered(_ item: MailItem, html: String?) -> Bool { offered(facts(item, html: html)) }

    private static func count(_ pattern: String, in s: String) -> Int {
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return 0 }
        return re.numberOfMatches(in: s, range: NSRange(s.startIndex..., in: s))
    }
}

/// The Focus rule per mail, remembered so the reader does not scan the body on every render. Keyed by the mail and
/// whether (and how much of) its body has arrived, so a fetched body decides again.
@MainActor enum FocusOfferCache {
    private static var seen: [String: Bool] = [:]

    static func offered(_ item: MailItem, html: String?) -> Bool {
        let key = "\(item.id)|\(item.lane.rawValue)|\(item.category.rawValue)|\(html?.utf8.count ?? -1)"
        if let hit = seen[key] { return hit }
        if seen.count > 400 { seen.removeAll() }
        let offered = FocusOffer.offered(item, html: html)
        seen[key] = offered
        return offered
    }
}
