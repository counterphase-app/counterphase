// Small pure helpers ported from tools/nc/ui/app.js: initials, avatar hue, the category chip, times,
// attachment tags. Kept free of SwiftUI state so tests can pin them to the prototype's behaviour.

import Foundation
import CounterphaseCore

public enum MailPresentation {
    /// `initials(name)`: first letter of the first and last word, letters and digits only.
    public static func initials(_ name: String) -> String {
        let cleaned = String(name.unicodeScalars.map { s -> Character in
            (CharacterSet.letters.contains(s) || CharacterSet.decimalDigits.contains(s) || s == " ") ? Character(s) : " "
        })
        let words = cleaned.split(whereSeparator: \.isWhitespace)
        guard let first = words.first?.first else { return "?" }
        let last = words.count > 1 ? String(words.last!.first!) : ""
        return (String(first) + last).uppercased()
    }

    /// `hue(text)`: a stable 0–359 hue per sender, the prototype's 31-multiplier hash over code points.
    public static func hue(_ text: String) -> Int {
        var h = 0
        for scalar in text.unicodeScalars { h = (h * 31 + Int(scalar.value)) % 360 }
        return h
    }

    /// Filed mail (3 December 2026): "in Newsletters", the folder or Gmail label it shows from; nil for the inbox.
    public static func folderChip(_ item: MailItem) -> String? {
        item.folder.map { "in " + AccountFolders.friendlyName($0) }
    }

    /// The folder chip's hover: who filed it, and the server's own name (Gmail: archiving keeps the label).
    public static func folderHelp(_ item: MailItem) -> String {
        guard let folder = item.folder else { return "" }
        let name = AccountFolders.friendlyName(folder)
        var out = "Filed in \(name) by you or a mail rule · On the server: \(folder)"
        if item.filedByLabel { out += ". A Gmail label: remove it in Gmail to archive" }
        return out
    }

    /// Why Archive cannot act on this mail, or nil when it can: Gmail mail shown through a user label.
    public static func archiveRefusal(_ item: MailItem) -> String? {
        item.filedByLabel ? "Gmail files this under a label; remove the label in Gmail to archive it" : nil
    }

    /// Delete moves to Trash on every server but Gmail (its Trash is a label). Mail shown through a Gmail label is
    /// refused before anything is tried; other Gmail mail is refused by the writer, and comes back.
    public static func deleteRefusal(_ item: MailItem) -> String? {
        item.filedByLabel ? "Gmail mail cannot be moved to Trash from here yet; archive it instead" : nil
    }

    /// `mailCat(it)[1]`: the label a card shows, from the reason the mail was kept.
    public static func categoryLabel(_ item: MailItem) -> String {
        let why = item.why
        if item.pinned { return "pinned" }
        // A note you sent yourself is never "person" or "reply" (owner, 4 December 2026: "why would I answer myself?").
        if item.noteToSelf { return "note to self" }
        if why.hasPrefix("Waiting for your reply") { return "reply" }
        if why.hasPrefix("Asks you to act") { return "to do" }
        if why.hasPrefix("Family") {
            let rest = why.replacingOccurrences(of: "Family · ", with: "").lowercased()
            return rest.isEmpty || rest == "family" ? "family" : rest
        }
        if why.contains("writer") { return "writer" }
        switch item.kind {
        case .people: return "person"
        case .content: return "reading"
        case .shopping: return "shopping"
        case .notification: return "notice"
        }
    }

    static let chipHues: [String: ChipHue] = [
        "reply": .coral, "to do": .amber, "pinned": .violet, "writer": .blue, "reading": .blue, "school": .green,
        "family": .green, "kids' activity": .green, "home": .green, "health": .green, "person": .teal, "note to self": .sand, "shopping": .sand,
        "notice": .grey, "service": .grey,
    ]

    public static func chipHue(_ label: String) -> ChipHue { chipHues[label] ?? .grey }

    /// `fileTag(files)`: "PDF", "image +1" and so on.
    public static func fileTag(_ files: [String]) -> String? {
        guard let first = files.first else { return nil }
        let ext = (first.split(separator: ".").last.map(String.init) ?? "").lowercased()
        let tag: String = switch ext {
        case "pdf": "PDF"
        case "png", "jpg", "jpeg", "gif", "heic", "webp": "image"
        case "ics": "invite"
        case "doc", "docx", "pages", "txt", "rtf": "doc"
        case "xls", "xlsx", "csv", "numbers": "sheet"
        default: "file"
        }
        return files.count > 1 ? "\(tag) +\(files.count - 1)" : tag
    }

    /// `needCount(list)`: "2 need you · 1 pinned".
    public static func needCount(_ list: [MailItem]) -> String {
        let need = list.filter { $0.todo && !$0.pinned }.count
        let pins = list.filter(\.pinned).count
        return [need > 0 ? "\(need) need you" : "", pins > 0 ? "\(pins) pinned" : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static let groupLabels: [String: String] = [
        "newsletter": "Newsletters", "notification": "Notifications", "promotion": "Promotions", "receipt": "Receipts",
        "delivery": "Deliveries", "other": "Other", "later": "Later",
    ]

    public static func groupLabel(_ cat: String) -> String { groupLabels[cat] ?? cat }

    static let groupHues: [String: ChipHue] = [
        "todo": .amber, "newmore": .amber, "recentmore": .grey, "earlier": .grey, "older": .grey, "newsletter": .blue,
        "notification": .grey, "promotion": .sand, "receipt": .sand, "delivery": .teal, "other": .grey, "later": .violet,
        "sent": .sand,
    ]

    public static func groupHue(_ cat: String) -> ChipHue { groupHues[cat] ?? .grey }

    // MARK: R2-A hierarchy copy

    /// The Mail tab's subtitle.
    public static let tabSubtitle = "Sorted by what matters, not by time."
    /// The one bar at the top of Mail.
    public static let omnibarTitle = "Search or ask"
    /// The Still to do line shows only its title and count; this explains it on hover.
    public static let todoPeek = ""
    public static let todoHelp = "Open requests and pins."

    /// Hover text for a collapsed line, by its category (the visible line stays short).
    public static func groupHelp(_ cat: String) -> String? {
        switch cat {
        case "todo": todoHelp
        case "earlier": "Older mail, and mail you have replied to."
        case "sent": "What you sent in the last \(MailFeed.sentDays) days. Search in:sent for the last 90 days; older sent mail is in your mail app."
        default: nil
        }
    }

    /// Title and explainer of each section header. `count` is the held-back total.
    public static func sectionCopy(_ section: MailSection, count: Int = 0) -> (title: String, subtitle: String) {
        switch section {
        case .new: ("Matters now", "What Counterphase thinks deserves you first. Not everything new.")
        case .recent: ("Still relevant", "Seen, important, still in your inbox.")
        case .reading: ("Worth reading", "Writers and lists you open. Not counted as needing you.")
        case .held: (count > 0 ? "Held back · \(count)" : "Held back", "Judged able to wait. Check any time.")
        }
    }

    /// The why line as shown: "Not sure · …" when the rules are unsure about mail they put in front of you (rules
    /// revision 2). The stored why stays as the rules wrote it.
    public static func displayWhy(_ item: MailItem) -> String {
        guard !item.why.isEmpty, item.confidence == .low, item.lane != .held else { return item.why }
        return "Not sure · " + item.why
    }

    /// The hover text on a why line: the evidence when unsure, else the Why here hint.
    public static func whyHelp(_ item: MailItem) -> String {
        guard item.confidence == .low, item.lane != .held, !item.evidence.isEmpty else { return "Why here (I)" }
        return "Not sure: " + item.evidence.joined(separator: "; ") + ". Why here (I)"
    }

    /// The Earlier line's peek: empty, or "2 open requests" when some still need you.
    public static func earlierPeek(_ list: [MailItem]) -> String {
        let open = list.filter { $0.todo && !$0.pinned }.count
        return open == 0 ? "" : "\(open) open \(open == 1 ? "request" : "requests")"
    }

    /// The short tier name a search result's badge shows.
    public static func tierBadge(_ item: MailItem) -> String {
        if item.later != nil { return "Later" }
        if item.isWorthReading { return "Worth reading" }
        switch item.tier {
        case .new: return "Matters now"
        case .recent: return "Still relevant"
        case .earlier: return "Earlier"
        case .held, .heldOld: return "Held back"
        }
    }

    /// The one line a compact row shows after the subject: the summary's gist, else the why. The runtime puts the v3 summary's
    /// `gist` in `summary` (a v2 row's summary otherwise); a long v2 summary is cut to its first sentence.
    public static func gistLine(for item: MailItem) -> String {
        let s = item.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        if let end = s.firstIndex(where: { ".!?".contains($0) }), s.index(after: end) < s.endIndex {
            return String(s[...end])
        }
        return s
    }

    /// What a compact row's second line says (2 December 2026: two-line rows show more of the summary). The whole
    /// summary when there is one, the row cuts it at two lines; else the why when the section shows it; else nothing,
    /// and the row stays one line.
    public static func aiLine(for item: MailItem, showWhy: Bool) -> (text: String, isWhy: Bool) {
        let s = item.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { return (s, false) }
        return showWhy ? (displayWhy(item), true) : ("", false)
    }

    /// What a compact row shows after the subject, and whether it is the why (violet) rather than the gist.
    public static func rowLine(for item: MailItem, showWhy: Bool) -> (text: String, isWhy: Bool) {
        let gist = gistLine(for: item)
        if !gist.isEmpty { return (gist, false) }
        return showWhy ? (displayWhy(item), true) : ("", false)
    }
}

/// `when(ts, long)` in en-GB: a time for today, "28 Nov" this year, "28 Nov 2025" otherwise.
public struct MailClock: Sendable, Equatable {
    public var now: Date
    public var calendar: Calendar

    public init(now: Date = Date(), calendar: Calendar = .current) {
        self.now = now
        var c = calendar
        c.locale = Locale(identifier: "en_GB")
        self.calendar = c
    }

    private static let formatterLock = NSLock()
    private nonisolated(unsafe) static var formatters: [String: DateFormatter] = [:]

    private func format(_ pattern: String, _ date: Date) -> String {
        let key = "\(pattern)|\(calendar.timeZone.identifier)|\(calendar.identifier)"
        Self.formatterLock.lock()
        defer { Self.formatterLock.unlock() }
        if let cached = Self.formatters[key] {
            return cached.string(from: date)
        }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = pattern
        Self.formatters[key] = f
        return f.string(from: date)
    }

    public func short(_ ts: Timestamp) -> String {
        let d = Date(timeIntervalSince1970: TimeInterval(ts))
        if calendar.isDate(d, inSameDayAs: now) { return format("HH:mm", d) }
        if calendar.component(.year, from: d) != calendar.component(.year, from: now) { return format("d MMM yyyy", d) }
        return format("d MMM", d)
    }

    public func long(_ ts: Timestamp) -> String {
        format("EEE d MMM yyyy, HH:mm", Date(timeIntervalSince1970: TimeInterval(ts)))
    }

    /// `laterTime(n)`: 1 this evening, 2 tomorrow morning, 3 the weekend, 4 next week.
    public func later(_ choice: Int) -> Timestamp {
        let c = calendar
        var d = now
        let hour = c.component(.hour, from: d)
        func at(_ day: Date, _ h: Int) -> Date { c.date(bySettingHour: h, minute: 0, second: 0, of: day) ?? day }
        func ahead(to weekday: Int) -> Date {        // JS getDay: 0 Sunday … 6 Saturday; Calendar weekday: 1 Sunday
            let today = c.component(.weekday, from: d) - 1
            let n = (weekday - today + 7) % 7
            return c.date(byAdding: .day, value: n == 0 ? 7 : n, to: d) ?? d
        }
        switch choice {
        case 1: d = hour >= 18 ? d.addingTimeInterval(3 * 3600) : at(d, 18)
        case 2: d = at(c.date(byAdding: .day, value: 1, to: d) ?? d, 8)
        case 3: d = at(ahead(to: 6), 9)
        default: d = at(ahead(to: 1), 8)
        }
        return Timestamp(d.timeIntervalSince1970)
    }

    /// The four Later times as the chooser shows them: "This evening · 18:00", "Tomorrow · Thu 08:00".
    public var laterChoices: [LaterChoice] {
        let evening = calendar.component(.hour, from: now) >= 18
        let titles = [evening ? "In 3 hours" : "This evening", "Tomorrow", "This weekend", "Next week"]
        return (1...4).map { n in
            let until = later(n)
            let d = Date(timeIntervalSince1970: TimeInterval(until))
            let when = calendar.isDate(d, inSameDayAs: now) ? format("HH:mm", d) : format("EEE d MMM, HH:mm", d)
            return LaterChoice(number: n, title: titles[n - 1], until: until, when: when)
        }
    }

    /// Pick… (7 December 2026): the picker opens a day on from this, so tomorrow at 08:00, like Later's Tomorrow.
    public var pickFrom: Date { calendar.date(bySettingHour: 8, minute: 0, second: 0, of: now) ?? now }
}

/// One of Later's four times (L, then 1–4 or a click in the chooser).
public struct LaterChoice: Equatable, Sendable, Identifiable {
    public var number: Int
    public var title: String
    public var until: Timestamp
    /// "18:00" today, else "Sat 6 Dec, 09:00".
    public var when: String
    public var id: Int { number }

    /// The chooser's line and the status bar while it shows.
    public static let prompt = "Hide it until…"
    /// The status bar while a mail's or an event's chooser shows (5: Pick…, a day and a time).
    public static let keysHint = "Later: pick a time, press 1–4, or 5 to pick a time · Esc cancels"

    // Pick… (5), shared by the mail, reminder and event choosers (7 December 2026).
    /// The button's title.
    public static let pickTitle = "Pick…"
    /// The button's second line: "a time" (mail, a timed event) or "a day" (a reminder, an all-day event).
    public static func pickWhen(time: Bool) -> String { time ? "a time" : "a day" }
    /// The button's hover and spoken label.
    public static func pickHelp(time: Bool) -> String { time ? "Pick a day and time" : "Pick a day" }
    /// A picked time that has already gone: the chooser stays open with this line.
    public static let pastLine = "That time has passed. Pick a later one."
}
