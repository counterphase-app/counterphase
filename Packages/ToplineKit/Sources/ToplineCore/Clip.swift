import Foundation

/// Where a clip came from (P4-P): how it reached Topline, and the app or website it was pinned in.
public struct ClipOrigin: Codable, Hashable, Sendable {
    /// How the clip reached Topline.
    public enum Channel: String, Codable, Sendable, CaseIterable {
        /// The Pin button in a web pane's toolbar.
        case webPane
        /// `topline://pin?url=…&title=…&text=…`, for Shortcuts, scripts and bookmarklets.
        case urlScheme
        /// Services → Pin to Topline, from any app.
        case services
        /// A URL or text dropped on the Pinned section.
        case drop
    }

    public var channel: Channel
    /// The app or website, as shown on the row: "WhatsApp", "Safari".
    public var name: String?
    /// A stable identifier for `name`: the website's host, the app's bundle identifier, or
    /// `pane:<preset>` for a web pane (`pane:custom` for one the user added).
    public var identifier: String?

    public init(channel: Channel, name: String? = nil, identifier: String? = nil) {
        self.channel = channel
        self.name = name
        self.identifier = identifier
    }

    /// The R1 data class of a clip (P4-P). Clips from messaging (chat apps and panes, direct
    /// messages, webmail, private documents) are `messages`; clips of public web pages are `feeds`. A
    /// clip with no web link came from an app whose content is unknown, so it is treated as private.
    public static func dataClass(url: URL?, origin: String? = nil) -> DataClass {
        // Web panes show private apps unless they are a public feed (X, Threads, LinkedIn); the same
        // rule as `DataClass.of(sourceKind: .webPane)`.
        if let origin = origin?.lowercased(), origin.hasPrefix(panePrefix) {
            guard publicPanes.contains(String(origin.dropFirst(panePrefix.count))), let url,
                  let host = url.host()?.lowercased(), !isPrivate(host: host, path: url.path().lowercased()) else { return .messages }
            return .feeds
        }
        guard let url, let host = url.host()?.lowercased(), ["http", "https"].contains(url.scheme?.lowercased()) else {
            return .messages
        }
        if isPrivate(host: host, path: url.path().lowercased()) { return .messages }
        if let origin = origin?.lowercased(), isPrivate(host: origin, path: "") { return .messages }
        return .feeds
    }

    static let panePrefix = "pane:"
    /// Web pane presets whose pages are public posts. Every other pane is messaging.
    public static let publicPanes: Set<String> = ["x", "threads", "linkedin"]

    /// The `identifier` of a clip from a web pane.
    public static func paneIdentifier(presetID: String?) -> String { panePrefix + (presetID ?? "custom") }

    /// Hosts whose pages are private conversations or documents.
    static let privateHosts = [
        "whatsapp.com", "whatsapp.net", "discord.com", "discordapp.com", "messenger.com", "telegram.org",
        "slack.com", "teams.microsoft.com", "teams.live.com", "signal.org", "chat.google.com",
        "messages.google.com", "mail.google.com", "docs.google.com", "drive.google.com", "outlook.live.com",
        "outlook.office.com", "outlook.office365.com", "icloud.com", "proton.me", "fastmail.com",
    ]

    /// Direct-message areas of otherwise public social sites.
    static let privatePaths: [(host: String, path: String)] = [
        ("x.com", "/messages"), ("x.com", "/i/chat"), ("twitter.com", "/messages"), ("linkedin.com", "/messaging"),
        ("instagram.com", "/direct"), ("facebook.com", "/messages"), ("bsky.app", "/messages"),
        ("threads.net", "/direct"), ("threads.com", "/direct"),
    ]

    static func isPrivate(host: String, path: String) -> Bool {
        func matches(_ domain: String) -> Bool { host == domain || host.hasSuffix("." + domain) }
        if privateHosts.contains(where: matches) { return true }
        return privatePaths.contains { matches($0.host) && path.hasPrefix($0.path) }
    }
}

/// A clip the user is pinning, before validation (P4-P). Every entry point (web pane, URL scheme,
/// Services, drag and drop) produces one; `validated` applies the same rules and size caps to all.
public struct ClipInput: Sendable, Hashable {
    public var title: String?
    public var url: URL?
    public var text: String?
    public var origin: ClipOrigin

    public init(title: String? = nil, url: URL? = nil, text: String? = nil, origin: ClipOrigin) {
        self.title = title
        self.url = url
        self.text = text
        self.origin = origin
    }

    /// Size caps. Text beyond its cap is cut with an ellipsis; a link beyond its cap is refused, since a
    /// shortened link would point somewhere else.
    public enum Limit {
        public static let title = 200
        public static let text = 10_000
        public static let url = 2_048
        /// The whole `topline://pin` link, before it is parsed.
        public static let pinLink = 32_768
    }

    public enum Failure: Error, Equatable, LocalizedError {
        /// Neither a web link nor any text.
        case empty
        /// Only http and https links can be pinned.
        case unsupportedLink
        case linkTooLong
        /// Not a `topline://pin` link.
        case notAPinLink

        public var errorDescription: String? {
            switch self {
            case .empty: "There is nothing to pin: no link and no text."
            case .unsupportedLink: "Only web links (http or https) can be pinned."
            case .linkTooLong: "The link is too long to pin."
            case .notAPinLink: "This is not a Topline pin link."
            }
        }
    }

    /// The input with whitespace tidied, caps applied and a title chosen: the given title, else the
    /// first line of the text, else the link's host and path.
    public func validated() throws -> ClipInput {
        var result = self
        if let url {
            guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host() != nil else {
                throw Failure.unsupportedLink
            }
            guard url.absoluteString.count <= Limit.url else { throw Failure.linkTooLong }
        }
        result.text = Self.tidy(text, multiline: true).map { Self.cap($0, Limit.text) }
        guard url != nil || result.text != nil else { throw Failure.empty }
        let firstLine = result.text?.split(whereSeparator: \.isNewline).first.map(String.init)
        let fallback = url.map { url in
            let path = url.path() == "/" ? "" : url.path()
            return (url.host() ?? url.absoluteString) + path
        }
        let chosen = Self.tidy(title, multiline: false) ?? Self.tidy(firstLine, multiline: false) ?? fallback ?? "Clip"
        result.title = Self.cap(chosen, Limit.title)
        result.origin.name = Self.tidy(origin.name, multiline: false).map { Self.cap($0, 80) }
        result.origin.identifier = Self.tidy(origin.identifier, multiline: false).map { Self.cap($0, 255) }
        return result
    }

    // MARK: Entry points

    /// `topline://pin?url=…&title=…&text=…&source=…`. Every parameter is optional, but a link or text
    /// is required. `source` names the app or website that sent it.
    public static func pinLink(_ link: URL) throws -> ClipInput {
        guard link.scheme?.lowercased() == "topline", link.host()?.lowercased() == "pin" else { throw Failure.notAPinLink }
        guard link.absoluteString.count <= Limit.pinLink else { throw Failure.linkTooLong }
        let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        let url = try value("url").flatMap { raw -> URL? in
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            guard let url = URL(string: trimmed) else { throw Failure.unsupportedLink }
            return url
        }
        let source = value("source")
        return try ClipInput(title: value("title"), url: url, text: value("text"),
                             origin: ClipOrigin(channel: .urlScheme, name: source, identifier: url?.host()?.lowercased()))
            .validated()
    }

    /// Services → Pin to Topline: the selection as text and, when the app provides one, a link. A
    /// selection that is just a web link becomes the clip's link.
    public static func services(text: String?, url: URL?, appName: String?, bundleID: String?) throws -> ClipInput {
        var link = url.flatMap(webLink)
        var body = text
        if link == nil, let candidate = text.flatMap(Self.linkText) {
            link = candidate
            body = nil
        }
        return try ClipInput(title: nil, url: link, text: body,
                             origin: ClipOrigin(channel: .services, name: appName, identifier: bundleID)).validated()
    }

    /// A drop on the Pinned section: the first web link and the first text. A text that is just a
    /// link counts as the link. Files and other links are ignored.
    public static func drop(urls: [URL], texts: [String]) throws -> ClipInput {
        let link = urls.lazy.compactMap(webLink).first ?? texts.lazy.compactMap(linkText).first
        let text = texts.first { linkText($0) == nil }
        if link == nil, text == nil, !urls.isEmpty { throw Failure.unsupportedLink }
        return try ClipInput(title: nil, url: link, text: text,
                             origin: ClipOrigin(channel: .drop, name: link?.host(), identifier: link?.host()?.lowercased()))
            .validated()
    }

    /// The selection in a web pane, read only when the user presses Pin. Messaging panes (every pane
    /// but the public feeds) keep only the selection and the link: the page title can carry a chat's
    /// name, so the pane's name stands in.
    public static func webPane(name: String, presetID: String?, url: URL, pageTitle: String?,
                               selection: String?) throws -> ClipInput {
        let messaging = !isPublicPane(presetID)
        let title = messaging ? (tidy(selection, multiline: false) == nil ? name : nil) : pageTitle
        return try ClipInput(title: title, url: url, text: selection,
                             origin: ClipOrigin(channel: .webPane, name: name,
                                                identifier: ClipOrigin.paneIdentifier(presetID: presetID)))
            .validated()
    }

    /// X, Threads and LinkedIn panes show public posts; every other pane is messaging.
    public static func isPublicPane(_ presetID: String?) -> Bool {
        presetID.map(ClipOrigin.publicPanes.contains) ?? false
    }

    // MARK: Helpers

    private static func webLink(_ url: URL) -> URL? {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host() != nil else { return nil }
        return url
    }

    /// A text that is a single web link and nothing else.
    private static func linkText(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains(where: \.isWhitespace), let url = URL(string: trimmed) else { return nil }
        return webLink(url)
    }

    /// Trims, collapses runs of blank lines (or all whitespace when not multiline) and drops control
    /// characters. Nil when nothing is left.
    static func tidy(_ text: String?, multiline: Bool) -> String? {
        guard let text else { return nil }
        let cleaned = String(String.UnicodeScalarView(text.unicodeScalars.filter { scalar in
            !(CharacterSet.controlCharacters.contains(scalar) && scalar != "\n" && scalar != "\t")
        }))
        let result: String
        if multiline {
            var lines: [String] = []
            for line in cleaned.replacingOccurrences(of: "\r", with: "").split(separator: "\n", omittingEmptySubsequences: false) {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.isEmpty, lines.last?.isEmpty ?? true { continue }
                lines.append(trimmed)
            }
            result = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            result = cleaned.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }
        return result.isEmpty ? nil : result
    }

    public static func cap(_ text: String, _ limit: Int) -> String {
        guard text.count > limit else { return text }
        return String(text.prefix(limit - 1)).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
}

/// A pinned clip (P4-P): the user's own data, stored as one JSON file in the data folder's `clips/`
/// and mirrored into the index as an item of kind `.clip`.
public struct Clip: Codable, Hashable, Sendable, Identifiable {
    /// The file format this build writes.
    public static let format = 1
    /// The index source every clip belongs to.
    public static let sourceID: SourceID = "topline.clips"

    public var format: Int
    /// A lowercase UUID; also the file name.
    public var id: String
    public var title: String
    public var url: URL?
    /// The selected text, if any.
    public var text: String?
    public var origin: ClipOrigin
    public var createdAt: Date
    /// False once the user unpins it. An unpinned clip stays in its file until Done.
    public var pinned: Bool
    /// Set by Done: the clip leaves the Pinned list.
    public var doneAt: Date?

    public init(id: String = UUID().uuidString.lowercased(), input: ClipInput, createdAt: Date) {
        format = Self.format
        self.id = id
        title = input.title ?? "Clip"
        url = input.url
        text = input.text
        origin = input.origin
        self.createdAt = createdAt
        pinned = true
        doneAt = nil
    }

    /// The index item. The clip's file is the truth for its pin and Done state, so an index rebuilt
    /// from the files keeps them.
    public func item(source: SourceID = Clip.sourceID) -> Item {
        Item(source: source, sourceKind: .clip, kind: .clip, externalID: id,
             author: origin.name.map { Person(name: $0, address: origin.identifier) },
             title: title, body: text ?? "", timestamp: createdAt, deepLink: url, webURL: url,
             noveltyDate: createdAt, dateProvenance: .created,
             state: ItemState(isDone: doneAt != nil, isPinned: pinned && doneAt == nil))
    }

    /// The clip's data class for AI routing (R1).
    public var dataClass: DataClass { ClipOrigin.dataClass(url: url, origin: origin.identifier) }
}
