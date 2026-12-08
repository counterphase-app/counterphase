// Provenance-aware link policy for every URL Counterphase opens or renders as clickable
// (2026-12-06 prompt-injection plan, Slice A).
//   - `.untrusted` (mail, calendar events/invites, reminders, feeds, notes, model output): http, https and mailto only.
//   - `.agent` (agent posts, replies, drop-folder URLs, envelopes): https and shape-allow-listed app schemes only
//     (`t3code://threads/<env>/<id>` with no query, `vscode://file/...`, `cursor://file/...`, `obsidian://open?...`).
//   - `.appBuilt` (links Counterphase constructed itself): web, app schemes in `ExternalLinks.apps`, and `/System/Applications/*.app`.
// Every non-https open from `.untrusted` or `.agent` requires an explicit confirmation showing the full URL every time.

import Foundation

/// Where a link came from; determines which schemes and URL shapes are permitted.
public enum LinkProvenance: String, Sendable, Hashable, CaseIterable {
    /// External/untrusted text or item fields (mail, calendar invites/events, reminders, feeds, notes, model output).
    case untrusted
    /// Links supplied by a personal or coding agent (posts, replies, status drop folder, envelopes).
    case agent
    /// Links constructed by Counterphase itself (hand-overs, system app openers, Settings links, Mail/Reminders/Tasks).
    case appBuilt
}

public enum LinkPolicy {
    /// Allowed Obsidian `obsidian://open` query parameter names (read-only open parameters only).
    static let obsidianOpenParams: Set<String> = ["vault", "file", "path"]

    /// True when the raw URL string contains hidden, zero-width, bidi or control scalars.
    public static func hasUnsafeScalars(_ s: String) -> Bool {
        UntrustedText.hasHiddenScalars(s)
    }

    /// True when `url` is permitted for `provenance`.
    public static func allows(_ url: URL, provenance: LinkProvenance) -> Bool {
        let raw = url.absoluteString
        guard !raw.isEmpty, !hasUnsafeScalars(raw),
              let scheme = url.scheme?.lowercased() else { return false }
        // Reject credential-phishing userinfo ("https://bank.com@evil.example"). Apple Mail `message://` links carry
        // the RFC 5322 Message-ID (`<id@host>`) in the authority, so `message` is checked under `.appBuilt` only.
        if scheme != "message", url.user != nil || url.password != nil { return false }

        switch provenance {
        case .untrusted:
            return allowsWeb(url, scheme: scheme)
        case .agent:
            if scheme == "https" {
                return !(url.host(percentEncoded: false) ?? "").isEmpty
            }
            return allowsAgentAppLink(url, scheme: scheme)
        case .appBuilt:
            if scheme == "file" {
                // Only an app directly in /System/Applications (Calendar.app), never a file, script or other folder.
                let path = url.standardizedFileURL.path
                guard path.hasPrefix(ExternalLinks.systemApps) else { return false }
                let rest = path.dropFirst(ExternalLinks.systemApps.count).split(separator: "/")
                return rest.count == 1 && rest[0].hasSuffix(".app")
            }
            if ExternalLinks.web.contains(scheme) {
                return allowsWeb(url, scheme: scheme)
            }
            return ExternalLinks.apps.contains(scheme)
        }
    }

    /// Parses and validates a link string for `provenance`.
    public static func allows(_ text: String, provenance: LinkProvenance) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, !hasUnsafeScalars(trimmed), let url = URL(string: trimmed),
              allows(url, provenance: provenance) else { return nil }
        return url
    }

    /// Shape-allow-listed app schemes for agent-supplied links.
    public static func allowsAgentAppLink(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), !hasUnsafeScalars(url.absoluteString),
              url.user == nil, url.password == nil else { return false }
        return allowsAgentAppLink(url, scheme: scheme)
    }

    /// Exact T3 Code thread route: `t3code://threads/<env>/<id>` with no query and no fragment.
    public static func allowsT3Thread(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "t3code",
              !hasUnsafeScalars(url.absoluteString),
              url.user == nil, url.password == nil,
              url.host?.lowercased() == "threads",
              url.query == nil, url.fragment == nil else { return false }
        // Check raw path segments so an empty or traversal segment is rejected.
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        let rawPath = components.percentEncodedPath
        guard rawPath.hasPrefix("/") else { return false }
        let segments = rawPath.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
        guard segments.count == 2 else { return false }
        for seg in segments {
            guard !seg.isEmpty else { return false }
            let decoded = String(seg).removingPercentEncoding ?? String(seg)
            guard !decoded.isEmpty, decoded != ".", decoded != "..",
                  !decoded.contains("?"), !decoded.contains("#") else { return false }
        }
        return true
    }

    /// True when opening this allowed URL must show the full URL and ask the user every time.
    /// Every non-https open from untrusted or agent provenance asks every time.
    public static func requiresConfirmation(_ url: URL, provenance: LinkProvenance) -> Bool {
        guard allows(url, provenance: provenance) else { return false }
        guard url.scheme?.lowercased() != "https" else { return false }
        return provenance != .appBuilt
    }

    private static func allowsWeb(_ url: URL, scheme: String) -> Bool {
        guard ExternalLinks.web.contains(scheme) else { return false }
        if scheme == "https" || scheme == "http" { return !(url.host(percentEncoded: false) ?? "").isEmpty }
        if scheme == "mailto" { return !url.absoluteString.dropFirst("mailto:".count).isEmpty }
        return false
    }

    private static func allowsAgentAppLink(_ url: URL, scheme: String) -> Bool {
        switch scheme {
        case "t3code":
            return allowsT3Thread(url)
        case "vscode", "cursor":
            guard url.host?.lowercased() == "file",
                  url.query == nil, url.fragment == nil,
                  let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
            let path = components.path
            guard path.hasPrefix("/"), path.count > 1 else { return false }
            let parts = path.split(separator: "/")
            guard !parts.isEmpty, !parts.contains("..") else { return false }
            return true
        case "obsidian":
            guard url.host?.lowercased() == "open",
                  url.fragment == nil,
                  let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  components.path.isEmpty || components.path == "/",
                  let items = components.queryItems, !items.isEmpty else { return false }
            return items.allSatisfy { item in
                obsidianOpenParams.contains(item.name) && !(item.value ?? "").isEmpty
            }
        default:
            return false
        }
    }
}

public enum ExternalLinks {
    /// The web and mail. Plain http opens in the browser like https; only the browser handles either.
    public static let web: Set<String> = ["https", "http", "mailto"]

    /// The apps Counterphase hands over to, by their own link schemes: the coding and notes apps agents link to,
    /// the task apps, Telegram, Claude and Codex hand-overs, Mail's message links, Reminders and System Settings.
    public static let apps: Set<String> = [
        "t3code", "vscode", "cursor", "obsidian",
        "things", "todoist", "tg",
        "claude", "claude-cli", "codex",
        "message", "x-apple-reminderkit", "x-apple.systempreferences",
    ]

    public static var schemes: Set<String> { web.union(apps) }

    /// System apps opened by path (Calendar).
    static let systemApps = "/System/Applications/"

    /// True when the link may be handed to macOS for the given provenance (defaults to `.appBuilt` for callers checking
    /// the app-wide allow-list; untrusted callers should pass `.untrusted` or call `LinkPolicy.allows`).
    public static func allows(_ url: URL, provenance: LinkProvenance = .appBuilt) -> Bool {
        LinkPolicy.allows(url, provenance: provenance)
    }
}
