// Every account that is the owner (2 December 2026): mail addresses and social handles, one rule for "is this me".
// Onboarding's "Your accounts" and Settings keep them in `OwnerProfile`; the reply writer, the pipeline's own
// addresses and the knowledge layer's "mentions you" all ask `OwnAccounts.isMe`.
//
// Handles are kept in one normal form each:
//   Mastodon        "@name@server.example"     (typed as @name@server, server/@name or server/users/name)
//   Bluesky         "@name.bsky.social"        (a handle is a domain: name.bsky.social, or the owner's own domain)
//   YouTube         "youtube:@name" or "youtube:UC…"
//   X, GitHub       "x:name", "github:name"
// An email address stays as it is, lower-cased. "name@server" without the leading @ reads as an email address; a
// Mastodon address is written with it.

import Foundation

public enum OwnAccounts {
    public enum Kind: String, Sendable, Hashable, CaseIterable {
        case email, mastodon, bluesky, youtube, x, github

        public var title: String {
            switch self {
            case .email: "Email"
            case .mastodon: "Mastodon"
            case .bluesky: "Bluesky"
            case .youtube: "YouTube"
            case .x: "X"
            case .github: "GitHub"
            }
        }
    }

    /// An email address, lower-cased, when `s` is one ("Ada@Example.org"); nil otherwise.
    public static func email(_ s: String) -> String? {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !t.hasPrefix("@"), !t.contains(" "), !t.contains("/") else { return nil }
        let parts = t.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, validHost(String(parts[1])) else { return nil }
        return t
    }

    /// The normal form of a handle, or nil when `s` is not one (an email address is not a handle).
    public static func handle(_ s: String) -> String? {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !t.contains(" ") else { return nil }
        // Already normal, or written with a site prefix.
        for (prefix, kind) in [("x:", Kind.x), ("twitter:", .x), ("github:", .github), ("youtube:", .youtube)] where t.lowercased().hasPrefix(prefix) {
            return site(kind, String(t.dropFirst(prefix.count)))
        }
        // A profile address.
        if t.contains("/") {
            let withScheme = t.contains("://") ? t : "https://" + t
            guard let c = URLComponents(string: withScheme), var host = c.host?.lowercased() else { return nil }
            if host.hasPrefix("www.") { host.removeFirst(4) }
            if host.hasPrefix("m.") { host.removeFirst(2) }
            let path = c.path.split(separator: "/").map(String.init)
            switch host {
            case "x.com", "twitter.com": return path.first.flatMap { site(.x, $0) }
            case "github.com": return path.first.flatMap { site(.github, $0) }
            case "youtube.com":
                if path.count >= 2, path[0] == "channel" { return site(.youtube, path[1]) }
                return path.first.flatMap { $0.hasPrefix("@") ? site(.youtube, $0) : nil }
            case "bsky.app":
                guard path.count >= 2, path[0] == "profile" else { return nil }
                return bluesky(path[1])
            default:
                // A Mastodon profile: server/@name or server/users/name.
                guard validHost(host) else { return nil }
                if path.count == 1, path[0].hasPrefix("@") { return mastodon(String(path[0].dropFirst()), host) }
                if path.count == 2, path[0] == "users" { return mastodon(path[1], host) }
                return nil
            }
        }
        guard t.hasPrefix("@") else {
            // No leading @: a Bluesky domain handle ("ada.bsky.social"); "name@server" is an email address.
            return t.contains("@") ? nil : bluesky(t)
        }
        t.removeFirst()
        let parts = t.split(separator: "@", omittingEmptySubsequences: false).map(String.init)
        if parts.count == 2 { return mastodon(parts[0], parts[1]) }
        if parts.count == 1, parts[0].contains(".") { return bluesky(parts[0]) }
        return nil   // a bare "@name" names no site
    }

    /// Which kind of account a normal form is.
    public static func kind(_ normal: String) -> Kind {
        if normal.hasPrefix("x:") { return .x }
        if normal.hasPrefix("github:") { return .github }
        if normal.hasPrefix("youtube:") { return .youtube }
        if normal.hasPrefix("@") { return normal.dropFirst().contains("@") ? .mastodon : .bluesky }
        return .email
    }

    /// An email address or a handle in its normal form, and which it is; nil when it is neither.
    public static func classify(_ s: String) -> (value: String, kind: Kind)? {
        if let e = email(s) { return (e, .email) }
        if let h = handle(s) { return (h, kind(h)) }
        return nil
    }

    /// Whether `s` (an address, a handle in any form, a profile link) is one of the owner's.
    public static func isMe(_ s: String, addresses: some Sequence<String>, handles: some Sequence<String>) -> Bool {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !t.isEmpty else { return false }
        if addresses.contains(where: { $0.lowercased() == t }) { return true }
        let own = Set(handles.map { $0.lowercased() })
        guard !own.isEmpty else { return false }
        if let h = handle(t), own.contains(h) { return true }
        // A Mastodon address written without its leading @ ("ada@social.example").
        return !t.hasPrefix("@") && own.contains("@" + t)
    }

    /// The ways a handle is written in mail and posts, for the mention index: "@ada@social.example" and
    /// "social.example/@ada"; "@ada.bsky.social"; "x.com/ada"; "github.com/ada"; "youtube.com/@ada". Every form has
    /// at least two words, so a bare first name never counts as a mention.
    public static func writtenForms(_ normal: String) -> [String] {
        switch kind(normal) {
        case .mastodon:
            let parts = normal.dropFirst().split(separator: "@").map(String.init)
            guard parts.count == 2 else { return [normal] }
            return [normal, "\(parts[1])/@\(parts[0])"]
        case .bluesky: return [normal]
        case .x: return ["x.com/" + normal.dropFirst(2), "twitter.com/" + normal.dropFirst(2)]
        case .github: return ["github.com/" + normal.dropFirst(7)]
        case .youtube:
            let id = normal.dropFirst(8)
            return [id.hasPrefix("@") ? "youtube.com/\(id)" : "youtube.com/channel/\(id)"]
        case .email: return []
        }
    }

    // MARK: Parts

    static func mastodon(_ user: String, _ host: String) -> String? {
        let u = user.lowercased(), h = host.lowercased()
        guard validName(u), validHost(h) else { return nil }
        return "@\(u)@\(h)"
    }

    static func bluesky(_ domain: String) -> String? {
        let d = domain.lowercased()
        guard validHost(d), d != "bsky.social" else { return nil }
        return "@" + d
    }

    static func site(_ kind: Kind, _ name: String) -> String? {
        var n = name
        switch kind {
        case .youtube:
            if n.hasPrefix("UC"), n.count == 24, n.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) {
                return "youtube:" + n
            }
            if n.hasPrefix("@") { n.removeFirst() }
            guard validName(n.lowercased()) else { return nil }
            return "youtube:@" + n.lowercased()
        case .x, .github:
            if n.hasPrefix("@") { n.removeFirst() }
            let l = n.lowercased()
            guard validName(l), !["home", "settings", "explore", "login", "orgs", "topics"].contains(l) else { return nil }
            return "\(kind.rawValue):\(l)"
        default: return nil
        }
    }

    static func validName(_ n: String) -> Bool {
        !n.isEmpty && n.count <= 64 && n.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "." || $0 == "-") }
    }

    static func validHost(_ host: String) -> Bool {
        host.contains(".") && !host.hasPrefix(".") && !host.hasSuffix(".") && !host.contains("..") && host.count <= 253
            && host.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }
    }
}
