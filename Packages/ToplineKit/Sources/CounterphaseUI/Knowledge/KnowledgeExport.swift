// R4 Knowledge (send-only, docs/briefs/counterphase-integrations.md "Knowledge"): a deep summary, the reader's note and
// any focus highlights out to Markdown, into a folder the user picked once (an Obsidian vault's inbox, say). Pure:
// no SwiftUI. Never overwrites a file; never reads anything in the folder but the names it is about to use and,
// to offer an `obsidian://` link, whether a parent holds `.obsidian`.

import Foundation
import CounterphaseConfig
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseModels

/// What a summary, a save or a hand-over is about. Built from a mail, a feed item, an event, a reminder or an
/// agent row; nothing else in the Knowledge layer knows those types.
public struct KnowledgeSubject: Sendable, Hashable, Identifiable {
    public enum Kind: String, Sendable, Hashable, Codable { case mail, feed, event, reminder, agent }

    /// The item key the store uses: the Message-ID for mail, "feed:<feed>:<item>" for feed items.
    public var key: String
    public var kind: Kind
    public var title: String
    /// The sender, writer or channel.
    public var author: String
    /// The publication or feed, when it is not the author.
    public var publication: String
    /// The sender's address (mail), for auto-save by address or domain.
    public var address: String
    /// The article's own link (feed items); never a tracked mail link.
    public var url: URL?
    public var date: Date
    /// The feed's address (feed items), for auto-save by feed.
    public var feedAddress: String
    /// The mail's row id, for the reader and the body.
    public var mailID: Int64?
    /// Extra lines for a hand-over ("When", "List", "Project" …).
    public var details: [HandoverField]
    /// Where the item came from, carried into export and hand-over.
    public var source: SourceProvenance = .standard
    /// Why AI (deep summary, hand-over) may not use this item, e.g. "Not summarised: Telegram's terms"; nil when it may.
    public var aiBlocked: String?
    /// The short gist Counterphase already holds for it (a mail's one-line summary, a feed item's gist); a hand-over
    /// passes it under Summary while there is no deep summary, and the short paste request carries it.
    public var gist = ""
    /// Text the item itself carries rather than the store (a reminder's notes, the end of an agent's log): the body of a
    /// hand-over for the kinds that have no stored text.
    public var text = ""

    public init(key: String, kind: Kind, title: String, author: String = "", publication: String = "", address: String = "",
                url: URL? = nil, date: Date, feedAddress: String = "", mailID: Int64? = nil, details: [HandoverField] = []) {
        self.key = key; self.kind = kind; self.title = title; self.author = author; self.publication = publication
        self.address = address; self.url = url; self.date = date; self.feedAddress = feedAddress; self.mailID = mailID
        self.details = details
    }

    public var id: String { key }

    /// Deep summaries are for reading: mail and feed items.
    public var canSummarise: Bool { kind == .mail || kind == .feed }

    /// The item's provenance with the reader's source policy applied.
    public func withSource(_ source: SourceProvenance, policy: SourcePolicy) -> KnowledgeSubject {
        var s = self
        s.source = source
        s.aiBlocked = source.aiBlockedReason(policy)
        return s
    }

    /// The source line: "Writer · Publication".
    public var sourceLine: String {
        [author, publication == author ? "" : publication].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// The key a "Save automatically" switch is stored under: the sender's address, else the feed's address.
    public var autoSaveKey: String {
        if !address.isEmpty { return address.lowercased() }
        if !feedAddress.isEmpty { return FeedAddress.identity(feedAddress) }
        return ""
    }

    /// Who "Save automatically" names in its label.
    public var autoSaveLabel: String { kind == .feed ? (publication.isEmpty ? author : publication) : (author.isEmpty ? address : author) }
}

public struct HandoverField: Sendable, Hashable, Codable {
    public var label: String
    public var value: String
    public init(_ label: String, _ value: String) { self.label = label; self.value = value }
}

/// Everything a saved note holds.
public struct KnowledgeNote: Sendable, Hashable {
    public var subject: KnowledgeSubject
    public var summary: DeepSummary?
    /// The model that wrote the summary.
    public var model: String?
    public var note: String
    public var highlights: [String]
    /// The item's own text, for Save to knowledge (the article itself); nil for the Summary panel's save.
    public var article: String?

    public init(subject: KnowledgeSubject, summary: DeepSummary?, model: String? = nil, note: String = "", highlights: [String] = [],
                article: String? = nil) {
        self.subject = subject; self.summary = summary; self.model = model; self.note = note; self.highlights = highlights
        self.article = article
    }
}

public enum KnowledgeMarkdown {
    static func day(_ d: Date, _ tz: TimeZone) -> String { HighlightExport.isoDay(d, tz) }

    /// A tag Obsidian accepts: no spaces or '#'.
    static func tag(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "#", with: "")
            .split(whereSeparator: \.isWhitespace).joined(separator: "-")
        return t
    }

    /// The front matter: only the fields asked for, in their order; empty values are left out.
    public static func frontMatter(_ n: KnowledgeNote, fields: [String], tags: [String], timeZone: TimeZone) -> [String] {
        let s = n.subject
        var lines = ["---"]
        for field in fields {
            switch field {
            case "title": lines.append("title: " + HighlightExport.yaml(s.title.isEmpty ? "Untitled" : s.title))
            case "source":
                let source = s.publication.isEmpty ? (s.kind == .mail ? "email" : s.author) : s.publication
                if !source.isEmpty { lines.append("source: " + HighlightExport.yaml(source)) }
            case "author": if !s.author.isEmpty { lines.append("author: " + HighlightExport.yaml(s.author)) }
            case "url": if let u = s.url { lines.append("url: " + HighlightExport.yaml(u.absoluteString)) }
            case "date": lines.append("date: " + day(s.date, timeZone))
            case "topics":
                let topics = n.summary?.topics ?? []
                if !topics.isEmpty { lines.append("topics:"); lines += topics.map { "  - " + HighlightExport.yaml($0) } }
            case "tags":
                let clean = tags.map(tag).filter { !$0.isEmpty }
                if !clean.isEmpty { lines.append("tags:"); lines += clean.map { "  - " + HighlightExport.yaml($0) } }
            default: break
            }
        }
        // Provenance always travels with the note, whichever fields were asked for.
        if let via = s.source.exportLine { lines.append("via: " + HighlightExport.yaml(via)) }
        lines.append("---")
        return lines
    }

    /// The note: front matter (optional), title, source line, your note, the summary sections, highlights.
    public static func render(_ n: KnowledgeNote, values: KnowledgeValues = .defaults, frontMatter withFront: Bool = true,
                              timeZone: TimeZone = .current) -> String {
        let s = n.subject
        var lines: [String] = []
        if withFront { lines += frontMatter(n, fields: values.frontMatter, tags: values.tags, timeZone: timeZone) + [""] }
        lines.append("# " + (s.title.isEmpty ? "Untitled" : s.title).replacingOccurrences(of: "\n", with: " "))
        lines.append("")
        var source = [s.sourceLine, HighlightExport.longDay(s.date, timeZone)].filter { !$0.isEmpty }.joined(separator: " · ")
        if let u = s.url { source += " · [Original](\(u.absoluteString))" }
        lines.append(source)
        let note = n.note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !note.isEmpty { lines += ["", "## My note", "", note] }
        if let d = n.summary, !d.refused {
            if !d.topics.isEmpty || !d.keywords.isEmpty {
                lines += ["", "**Topics:** " + (d.topics + d.keywords).joined(separator: " · ")]
            }
            if !d.executive.isEmpty { lines += ["", "## Summary", "", d.executive] }
            if !d.keyPoints.isEmpty { lines += ["", "## Key points", ""] + d.keyPoints.map { "- " + $0 } }
            if !d.sections.isEmpty {
                lines += ["", "## Section by section"]
                for sec in d.sections { lines += ["", "### " + sec.heading, "", sec.summary] }
            }
        }
        let hl = n.highlights.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        if !hl.isEmpty {
            lines += ["", "## Highlights"]
            for h in hl { lines.append(""); lines += h.components(separatedBy: .newlines).map { $0.isEmpty ? ">" : "> " + $0 } }
        }
        if let model = n.model, n.summary != nil { lines += ["", "*Summary by \(model), via Counterphase.*"] }
        if let article = n.article?.trimmingCharacters(in: .whitespacesAndNewlines), !article.isEmpty {
            lines += ["", "## Article", "", article]
        }
        return lines.joined(separator: "\n") + "\n"
    }

    /// The file name from the pattern: {date} {title} {source} {author}; unsafe characters become spaces.
    public static func fileName(_ s: KnowledgeSubject, pattern: String = KnowledgeDefaults.filenamePattern, timeZone: TimeZone = .current) -> String {
        let banned = CharacterSet(charactersIn: "/\\:*?\"<>|#^[]{}").union(.controlCharacters).union(.newlines)
        func clean(_ t: String) -> String {
            String(String.UnicodeScalarView(t.unicodeScalars.map { banned.contains($0) ? " " : $0 }))
                .split(whereSeparator: { $0 == " " }).joined(separator: " ")
        }
        var name = pattern
        name = name.replacingOccurrences(of: "{date}", with: day(s.date, timeZone))
        name = name.replacingOccurrences(of: "{title}", with: clean(String(s.title.prefix(90))))
        name = name.replacingOccurrences(of: "{source}", with: clean(s.publication.isEmpty ? s.author : s.publication))
        name = name.replacingOccurrences(of: "{author}", with: clean(s.author))
        name = clean(name)
        name = String(name.prefix(120)).trimmingCharacters(in: CharacterSet(charactersIn: " ."))
        return (name.isEmpty ? "Note " + day(s.date, timeZone) : name) + ".md"
    }
}

// MARK: - Writing

/// The file system as the Knowledge layer uses it; tests pass a fake.
public protocol KnowledgeFileWriting: Sendable {
    func exists(_ url: URL) -> Bool
    func write(_ data: Data, to url: URL) throws
    /// Makes a folder and any missing parents; nothing happens when it exists.
    func makeDirectory(_ url: URL) throws
    /// Writes over a file Counterphase wrote before (an automatic highlights note).
    func replace(_ data: Data, at url: URL) throws
    /// A file's contents (to check a highlights note is the item's own before writing over it); nil when unreadable.
    func read(_ url: URL) -> Data?
}

extension KnowledgeFileWriting {
    public func read(_ url: URL) -> Data? { try? Data(contentsOf: url) }
    public func makeDirectory(_ url: URL) throws { try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) }
    public func replace(_ data: Data, at url: URL) throws { try PrivateFile.replace(data, at: url) }
}

/// The disk: a private temporary file published by exclusive rename (`PrivateFile`), never over an existing file.
public struct DiskFileWriter: KnowledgeFileWriting {
    public init() {}
    public func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }
    public func write(_ data: Data, to url: URL) throws { try PrivateFile.create(data, at: url) }
}

public enum KnowledgeFolder {
    /// Writes `markdown` as `name` in `folder`, never over an existing file ("… 2.md", "… 3.md").
    /// A name taken between the check and the write (another app saving at the same moment) is retried with the next
    /// number: the exclusive publish fails rather than replacing it.
    public static func write(_ markdown: String, named name: String, in folder: URL, writer: any KnowledgeFileWriting = DiskFileWriter()) throws -> URL {
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension.isEmpty ? "md" : (name as NSString).pathExtension
        let data = Data(markdown.utf8)
        return try PrivateFile.publish(preferred: folder.appendingPathComponent("\(base).\(ext)"), attempts: 500,
                                       exists: writer.exists) { try writer.write(data, to: $0) }
    }

    /// The Obsidian vault holding `folder`: the nearest parent (or the folder) with a `.obsidian` folder, up to six levels.
    public static func vault(containing folder: URL, writer: any KnowledgeFileWriting = DiskFileWriter()) -> URL? {
        var dir = folder.standardizedFileURL
        for _ in 0..<7 {
            if writer.exists(dir.appendingPathComponent(".obsidian")) { return dir }
            let up = dir.deletingLastPathComponent()
            if up.path == dir.path { break }
            dir = up
        }
        return nil
    }

    /// Whether `folder` is in an Obsidian vault: a `.obsidian` folder in it or above it (readable outside the sandbox,
    /// or when the vault itself was chosen), Obsidian's iCloud folder, or a folder named for Obsidian on the way
    /// (`~/Obsidian/notes`). Inside the sandbox only the chosen folder is visible, so the name is the usual clue.
    public static func looksLikeObsidian(_ folder: URL, writer: any KnowledgeFileWriting = DiskFileWriter()) -> Bool {
        if vault(containing: folder, writer: writer) != nil { return true }
        let parts = folder.standardizedFileURL.pathComponents.map { $0.lowercased() }
        return parts.contains { $0 == "icloud~md~obsidian" || $0.contains("obsidian") }
    }

    /// Where a saved note sits, for "Saved to Obsidian › notes".
    public struct Place: Sendable, Hashable {
        /// "Obsidian › notes", "Documents › Counterphase › Knowledge".
        public var folder: String
        /// `obsidian://open?path=…` when the folder is in a vault.
        public var obsidian: URL?
    }

    /// The place of `file`. In a vault: "Obsidian › " and the folders below the vault (the vault's own name when the
    /// note sits at its top, the last folder's name when the vault is not visible). Elsewhere: `display` with " › ".
    public static func place(of file: URL, display: String, chosenAsObsidian: Bool = false,
                             writer: any KnowledgeFileWriting = DiskFileWriter()) -> Place {
        let folder = file.deletingLastPathComponent().standardizedFileURL
        guard chosenAsObsidian || looksLikeObsidian(folder, writer: writer) else {
            let parts = display.split(separator: "/").map(String.init).filter { !$0.isEmpty }
            return Place(folder: parts.isEmpty ? display : parts.joined(separator: " › "), obsidian: nil)
        }
        var inside: [String]
        if let root = vault(containing: folder, writer: writer) {
            inside = Array(folder.pathComponents.dropFirst(root.standardizedFileURL.pathComponents.count))
            if inside.isEmpty { inside = [root.lastPathComponent] }
        } else {
            inside = [folder.lastPathComponent]
        }
        return Place(folder: (["Obsidian"] + inside).joined(separator: " › "), obsidian: obsidianLink(for: file))
    }

    /// `obsidian://open?path=<absolute path>` (Obsidian's documented URI), for a file inside a vault.
    public static func obsidianLink(for file: URL) -> URL? {
        var c = URLComponents()
        c.scheme = "obsidian"
        c.host = "open"
        c.queryItems = [URLQueryItem(name: "path", value: file.standardizedFileURL.path)]
        return c.url
    }
}

// MARK: - Automatic saves

/// "Save automatically" for a sender or feed: off by default, switched on per sender in the panel or listed in
/// `[knowledge] auto_save_senders`. Runs once per item, only after the deep summary exists.
public enum KnowledgeAutoSave {
    /// An entry matches an address exactly ("news@example.org"), a domain and its subdomains ("example.org"), or a feed
    /// by its normalised address.
    public static func matches(_ entry: String, subject: KnowledgeSubject) -> Bool {
        let e = entry.trimmingCharacters(in: .whitespaces).lowercased()
        guard !e.isEmpty else { return false }
        let address = subject.address.lowercased()
        if e.contains("://") {
            return !subject.feedAddress.isEmpty && FeedAddress.identity(e) == FeedAddress.identity(subject.feedAddress)
        }
        if e.contains("@") { return e == address }
        if e == subject.autoSaveKey { return true }
        var hosts: [String] = []
        if let at = address.lastIndex(of: "@") { hosts.append(String(address[address.index(after: at)...])) }
        if let feed = URL(string: subject.feedAddress)?.host(percentEncoded: false)?.lowercased() { hosts.append(feed) }
        if let u = subject.url?.host(percentEncoded: false)?.lowercased(), subject.kind == .feed { hosts.append(u) }
        return hosts.contains { $0 == e || $0.hasSuffix("." + e) || $0 == "www." + e }
    }

    public static func enabled(for subject: KnowledgeSubject, app: [String], file: [String]) -> Bool {
        guard subject.canSummarise else { return false }
        return (app + file).contains { matches($0, subject: subject) }
    }

    /// Save now? Only with a usable summary, a folder, the sender switched on, and no earlier save of this item.
    public static func shouldSave(subject: KnowledgeSubject, summary: DeepSummary?, hasFolder: Bool, app: [String], file: [String],
                                  alreadySaved: Bool) -> Bool {
        guard let summary, !summary.refused, !summary.isEmpty, hasFolder, !alreadySaved else { return false }
        return enabled(for: subject, app: app, file: file)
    }
}

/// Settings → Knowledge, in the `setting` table. The folders are security-scoped bookmarks; no file path is ever
/// taken from counterphase.toml. Older saved settings decode with the new fields at their defaults.
public struct KnowledgeSettings: Codable, Sendable, Hashable {
    public static let key = "knowledge.settings"
    /// A folder chosen for Knowledge (an Obsidian vault's inbox, say); wins over the Counterphase folder.
    public var folder: Data?
    public var folderPath: String = ""
    /// A folder chosen for hand-over files; wins over the Counterphase folder.
    public var handoverFolder: Data?
    public var handoverFolderPath: String = ""
    /// A folder chosen for highlights; wins over the Counterphase folder.
    public var highlightsFolder: Data?
    public var highlightsFolderPath: String = ""
    /// The Counterphase folder (by default ~/Documents/Counterphase) holding Knowledge/, Hand-overs/, Highlights/.
    public var root: Data?
    public var rootPath: String = ""
    /// Counterphase made the folder itself, so it may carry the app's icon.
    public var rootCreated = false
    /// Highlights save themselves to Highlights/ in the Counterphase folder.
    public var autoSaveHighlights = true
    /// Senders and feeds switched to "Save automatically" in the panel.
    public var autoSaveSenders: [String] = []
    /// The agent picked last.
    public var lastAgent: String = HandoverAgentID.claudeCode.rawValue
    /// Your own guidance for deep summaries (Settings → Knowledge → Summaries); empty means the default.
    public var summaryGuidance: String = ""
    /// The Knowledge folder was chosen as "Use an Obsidian vault…": the sandbox cannot see the vault's `.obsidian`
    /// above the chosen folder, so this says it is one.
    public var knowledgeInObsidian = false
    /// Hand to agent opt-in (owner, 6 December 2026): off by default for new installs. Existing installs with
    /// hand-over history or saved hand-over settings keep it on via one-time migration (`handoverOptInMigrated`).
    public var handoverEnabled = false
    /// Whether the user has seen and acknowledged the Hand to agent safety warning.
    public var handoverWarningSeen = false
    /// Whether the one-time opt-in migration check has run for this install.
    public var handoverOptInMigrated = false
    /// Per-agent mode for coding and other hand-over targets, keyed by `HandoverTarget.rawValue`.
    public var agentModes: [String: HandoverMode] = [:]

    /// Legacy compatibility view over `handoverEnabled` (`showHandover = .on` enables, `.off` disables).
    public var showHandover: HandoverVisibility {
        get { handoverEnabled ? .on : .off }
        set {
            handoverEnabled = (newValue == .on)
            if newValue == .on { handoverWarningSeen = true }
            handoverOptInMigrated = true
        }
    }

    public func mode(for target: HandoverTarget) -> HandoverMode {
        agentModes[target.rawValue] ?? .default
    }

    public mutating func setMode(_ mode: HandoverMode, for target: HandoverTarget) {
        agentModes[target.rawValue] = mode
    }

    /// True when this settings record holds saved hand-over choices (used by opt-in migration).
    public var hasSavedHandoverSettings: Bool {
        handoverFolder != nil || !handoverFolderPath.isEmpty || lastAgent != HandoverAgentID.claudeCode.rawValue || !agentModes.isEmpty
    }

    public init() {}

    enum CodingKeys: String, CodingKey {
        case folder, folderPath, handoverFolder, handoverFolderPath, highlightsFolder, highlightsFolderPath, root, rootPath, rootCreated
        case autoSaveHighlights, autoSaveSenders, lastAgent, summaryGuidance, knowledgeInObsidian
        case showHandover, handoverEnabled, handoverWarningSeen, handoverOptInMigrated, agentModes
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        folder = try c.decodeIfPresent(Data.self, forKey: .folder)
        folderPath = try c.decodeIfPresent(String.self, forKey: .folderPath) ?? ""
        handoverFolder = try c.decodeIfPresent(Data.self, forKey: .handoverFolder)
        handoverFolderPath = try c.decodeIfPresent(String.self, forKey: .handoverFolderPath) ?? ""
        highlightsFolder = try c.decodeIfPresent(Data.self, forKey: .highlightsFolder)
        highlightsFolderPath = try c.decodeIfPresent(String.self, forKey: .highlightsFolderPath) ?? ""
        root = try c.decodeIfPresent(Data.self, forKey: .root)
        rootPath = try c.decodeIfPresent(String.self, forKey: .rootPath) ?? ""
        rootCreated = try c.decodeIfPresent(Bool.self, forKey: .rootCreated) ?? false
        autoSaveHighlights = try c.decodeIfPresent(Bool.self, forKey: .autoSaveHighlights) ?? true
        autoSaveSenders = try c.decodeIfPresent([String].self, forKey: .autoSaveSenders) ?? []
        lastAgent = try c.decodeIfPresent(String.self, forKey: .lastAgent) ?? HandoverAgentID.claudeCode.rawValue
        summaryGuidance = try c.decodeIfPresent(String.self, forKey: .summaryGuidance) ?? ""
        knowledgeInObsidian = try c.decodeIfPresent(Bool.self, forKey: .knowledgeInObsidian) ?? false
        agentModes = (try? c.decodeIfPresent([String: HandoverMode].self, forKey: .agentModes)) ?? [:]

        if let explicit = try c.decodeIfPresent(Bool.self, forKey: .handoverEnabled) {
            handoverEnabled = explicit
            handoverWarningSeen = try c.decodeIfPresent(Bool.self, forKey: .handoverWarningSeen) ?? explicit
            handoverOptInMigrated = try c.decodeIfPresent(Bool.self, forKey: .handoverOptInMigrated) ?? true
        } else {
            // Legacy settings JSON from before opt-in: preserve explicit On or Off; leave Automatic unmigrated so
            // existing installs with hand-over history or saved settings keep it on.
            let legacy = try? c.decodeIfPresent(HandoverVisibility.self, forKey: .showHandover)
            switch legacy {
            case .on:
                handoverEnabled = true
                handoverWarningSeen = true
                handoverOptInMigrated = true
            case .off:
                handoverEnabled = false
                handoverWarningSeen = false
                handoverOptInMigrated = true
            case .automatic, nil:
                handoverEnabled = false
                handoverWarningSeen = false
                handoverOptInMigrated = false
            }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(folder, forKey: .folder)
        try c.encode(folderPath, forKey: .folderPath)
        try c.encodeIfPresent(handoverFolder, forKey: .handoverFolder)
        try c.encode(handoverFolderPath, forKey: .handoverFolderPath)
        try c.encodeIfPresent(highlightsFolder, forKey: .highlightsFolder)
        try c.encode(highlightsFolderPath, forKey: .highlightsFolderPath)
        try c.encodeIfPresent(root, forKey: .root)
        try c.encode(rootPath, forKey: .rootPath)
        try c.encode(rootCreated, forKey: .rootCreated)
        try c.encode(autoSaveHighlights, forKey: .autoSaveHighlights)
        try c.encode(autoSaveSenders, forKey: .autoSaveSenders)
        try c.encode(lastAgent, forKey: .lastAgent)
        try c.encode(summaryGuidance, forKey: .summaryGuidance)
        try c.encode(knowledgeInObsidian, forKey: .knowledgeInObsidian)
        try c.encode(showHandover, forKey: .showHandover)
        try c.encode(handoverEnabled, forKey: .handoverEnabled)
        try c.encode(handoverWarningSeen, forKey: .handoverWarningSeen)
        try c.encode(handoverOptInMigrated, forKey: .handoverOptInMigrated)
        try c.encode(agentModes, forKey: .agentModes)
    }
}
