// Highlights out to Markdown: an Obsidian-compatible note (YAML front matter, the title, the source line, one quote
// per highlight), written to a folder the user picked once and that the app keeps as a security-scoped bookmark.
// Nothing else leaves the Mac.

import Foundation
import CounterphaseCore
import CounterphaseStore
#if os(macOS)
import AppKit
#endif

/// What a highlighted item is, for the note's `kind`, its tag and the Highlights list.
public enum HighlightKind: String, Sendable, Hashable, CaseIterable {
    case newsletter, mail, feedArticle = "feed article", post, video, podcast

    /// The Obsidian tag: one word, no spaces.
    public var tag: String { rawValue.replacingOccurrences(of: " ", with: "-") }

    public var title: String {
        switch self {
        case .newsletter: "Newsletter"
        case .mail: "Mail"
        case .feedArticle: "Feed article"
        case .post: "Post"
        case .video: "Video"
        case .podcast: "Podcast"
        }
    }

    /// Unknown or empty (older rows) reads as a newsletter, as every highlights note said before.
    public init(stored: String) { self = HighlightKind(rawValue: stored) ?? .newsletter }

    /// A mail: a newsletter when it is content or came from a list, else plain mail.
    public static func of(mail m: MailItem) -> HighlightKind {
        m.category == .newsletter || m.kind == .content || m.bulk ? .newsletter : .mail
    }
}

public enum HighlightExport {
    public struct Source: Sendable, Equatable {
        public var title: String
        /// The writer or sender.
        public var sender: String
        public var address: String
        /// The item's own date (the note's `date` and its file name).
        public var date: Date
        /// The highlights' key (Message-ID, "feed:<feed>:<item>", Reading list ref): the note's `counterphase_id`.
        public var key: String
        public var kind: HighlightKind
        /// The publication or feed, when it is not the sender: the folder the note goes in.
        public var publication: String
        public var url: URL?

        public init(title: String, sender: String, address: String, date: Date, key: String = "", kind: HighlightKind = .newsletter,
                    publication: String = "", url: URL? = nil) {
            self.title = title; self.sender = sender; self.address = address; self.date = date
            self.key = key; self.kind = kind; self.publication = publication; self.url = url
        }

        /// What the note is filed under: the publication, else the sender, else the sender's domain.
        public var sourceName: String {
            let p = publication.trimmingCharacters(in: .whitespacesAndNewlines)
            if !p.isEmpty { return p }
            let s = sender.trimmingCharacters(in: .whitespacesAndNewlines)
            if !s.isEmpty { return s }
            if let at = address.lastIndex(of: "@") { return String(address[address.index(after: at)...]) }
            return address
        }

        public var record: HighlightItemRecord {
            HighlightItemRecord(key: key, title: title, source: sourceName, kind: kind.rawValue,
                                author: sender == sourceName ? "" : sender, address: address, url: url?.absoluteString,
                                date: Int(date.timeIntervalSince1970))
        }

        public init(record r: HighlightItemRecord) {
            self.init(title: r.title, sender: r.author.isEmpty ? r.source : r.author, address: r.address,
                      date: Date(timeIntervalSince1970: TimeInterval(r.date)), key: r.key, kind: HighlightKind(stored: r.kind),
                      publication: r.author.isEmpty ? "" : r.source, url: r.url.flatMap(URL.init(string:)))
        }
    }

    static func calendar(_ zone: TimeZone) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        c.locale = Locale(identifier: "en_GB")
        return c
    }

    static func isoDay(_ d: Date, _ zone: TimeZone) -> String {
        let c = calendar(zone).dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func longDay(_ d: Date, _ zone: TimeZone) -> String {
        let f = DateFormatter()
        f.calendar = calendar(zone)
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = zone
        f.dateFormat = "d MMMM yyyy"
        return f.string(from: d)
    }

    /// A YAML double-quoted scalar.
    static func yaml(_ s: String) -> String {
        var out = "\""
        for ch in s {
            switch ch {
            case "\\": out += "\\\\"
            case "\"": out += "\\\""
            case "\n", "\r": out += " "
            case "\t": out += " "
            default: out.append(ch)
            }
        }
        return out + "\""
    }

    /// The note's `counterphase_id`: a short, stable hash of the item's key (the key itself, a Message-ID, stays out
    /// of the file). Saving again checks it before writing over a note of the same name.
    public static func itemID(_ key: String) -> String {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for b in key.utf8 { h ^= UInt64(b); h &*= 0x0000_0100_0000_01b3 }
        return String(h, radix: 16)
    }

    /// The `counterphase_id` in a note's front matter, if it has one.
    public static func itemID(in note: String) -> String? {
        guard note.hasPrefix("---") else { return nil }
        for line in note.split(separator: "\n", omittingEmptySubsequences: false).dropFirst() {
            if line == "---" { break }
            if line.hasPrefix("counterphase_id:") {
                return line.dropFirst("counterphase_id:".count).trimmingCharacters(in: CharacterSet(charactersIn: " \""))
            }
        }
        return nil
    }

    /// The note: front matter, title, source line, then each highlight as a block quote, in reading order.
    /// `firstHighlighted` is the note's `created` day (the export day when not known).
    public static func markdown(_ source: Source, highlights: [String], exported: Date, firstHighlighted: Date? = nil,
                                timeZone: TimeZone = .current) -> String {
        let title = source.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Untitled" : source.title
        let quotes = highlights.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        let from = source.sourceName
        var lines = [
            "---",
            "title: \(yaml(title))",
            "author: \(yaml(source.sender.isEmpty ? from : source.sender))",
        ]
        if !source.publication.isEmpty, source.publication != source.sender { lines.append("publication: \(yaml(source.publication))") }
        if !source.address.isEmpty { lines.append("email: \(yaml(source.address))") }
        if let url = source.url { lines.append("url: \(yaml(url.absoluteString))") }
        lines += [
            "kind: \(source.kind.rawValue)",
            "date: \(isoDay(source.date, timeZone))",
            "created: \(isoDay(firstHighlighted ?? exported, timeZone))",
            "updated: \(isoDay(exported, timeZone))",
            "highlights: \(quotes.count)",
            "source: counterphase",
        ]
        if !source.key.isEmpty { lines.append("counterphase_id: \(itemID(source.key))") }
        lines += [
            "tags:",
            "  - highlights",
            "  - \(source.kind.tag)",
            "---",
            "",
            "# \(title.replacingOccurrences(of: "\n", with: " "))",
            "",
            "From \(from.isEmpty ? source.address : from) · \(longDay(source.date, timeZone))",
        ]
        for text in quotes {
            lines.append("")
            lines += text.components(separatedBy: .newlines).map { $0.isEmpty ? ">" : "> " + $0 }
        }
        return lines.joined(separator: "\n") + "\n"
    }

    /// Characters no file system takes, or that break Obsidian's links.
    static let banned = CharacterSet(charactersIn: "/\\:*?\"<>|#^[]").union(.controlCharacters).union(.newlines)
        .union(CharacterSet(charactersIn: "\u{200B}\u{2060}\u{FEFF}"))

    /// One path component: banned characters become spaces, runs of spaces fold, no leading or trailing dots or
    /// spaces (hidden files, Windows), composed Unicode (one spelling on every disk), at most `limit` characters.
    static func component(_ s: String, limit: Int) -> String {
        var clean = String(String.UnicodeScalarView(s.precomposedStringWithCanonicalMapping.unicodeScalars.map { banned.contains($0) ? " " : $0 }))
        clean = clean.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        let trim = CharacterSet(charactersIn: " .")
        clean = clean.trimmingCharacters(in: trim)
        clean = String(clean.prefix(limit)).trimmingCharacters(in: trim)
        return clean
    }

    /// "Title 2026-12-01.md", safe for any file system and short enough for Obsidian's links.
    public static func fileName(title: String, date: Date, timeZone: TimeZone = .current) -> String {
        let clean = component(title, limit: 80)
        return "\(clean.isEmpty ? "Highlights" : clean) \(isoDay(date, timeZone)).md"
    }

    /// Names Windows reserves (a synced vault may reach a Windows machine).
    static let reserved = Set(["CON", "PRN", "AUX", "NUL"] + (1...9).flatMap { ["COM\($0)", "LPT\($0)"] })

    /// The source's folder in Highlights/: safe for any file system, never empty, never a reserved name.
    public static func folderName(_ source: String) -> String {
        var clean = component(source, limit: 60)
        if clean.isEmpty { return "Other" }
        if reserved.contains(clean.uppercased()) || reserved.contains(clean.split(separator: ".").first.map { String($0).uppercased() } ?? "") {
            clean += " (source)"
        }
        return clean
    }

    /// "Source/Title 2026-12-01.md": where an item's automatic note goes, relative to the Highlights folder. The date
    /// is the item's own, so the same item always gets the same name.
    public static func relativePath(_ source: Source, timeZone: TimeZone = .current) -> String {
        folderName(source.sourceName) + "/" + fileName(title: source.title, date: source.date, timeZone: timeZone)
    }

    /// Writes the note into `folder`, never over an existing file ("… 2.md", "… 3.md").
    public static func write(_ markdown: String, named name: String, in folder: URL) throws -> URL {
        let base = (name as NSString).deletingPathExtension
        return try PrivateFile.publish(Data(markdown.utf8), preferred: folder.appendingPathComponent("\(base).md"))
    }
}

/// The export folder, kept as a security-scoped bookmark so the sandboxed app can write there again.
public enum ExportFolder {
    public static func bookmark(for url: URL) throws -> Data {
        try url.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
    }

    /// The folder and fresh bookmark data when the old one went stale; nil when it cannot be resolved.
    public static func resolve(_ data: Data) -> (url: URL, refreshed: Data?)? {
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [.withSecurityScope], relativeTo: nil,
                                 bookmarkDataIsStale: &stale) else { return nil }
        return (url, stale ? try? bookmark(for: url) : nil)
    }

    /// Runs `body` with access to the folder.
    public static func withAccess<T>(_ url: URL, _ body: (URL) throws -> T) rethrows -> T {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return try body(url)
    }

    #if os(macOS)
    /// Asks for a folder. Nothing is written until the user chooses one.
    @MainActor public static func choose() -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = "Use this folder"
        panel.message = "Choose where Counterphase saves highlights as Markdown, for example a folder in your Obsidian vault."
        return panel.runModal() == .OK ? panel.url : nil
    }
    #endif
}

extension HighlightExport.Source {
    /// From the item alone: a feed item ("feed:…" key) is a feed article under its writer; a mail is a newsletter or
    /// plain mail under its sender.
    public static func of(_ m: MailItem) -> HighlightExport.Source {
        let date = Date(timeIntervalSince1970: TimeInterval(m.ts))
        let key = m.mid
        if m.mid.hasPrefix("feed:") {
            return HighlightExport.Source(title: m.subject, sender: m.from, address: "", date: date, key: key, kind: .feedArticle)
        }
        return HighlightExport.Source(title: m.subject, sender: m.from, address: m.addr, date: date, key: key, kind: HighlightKind.of(mail: m))
    }
}
