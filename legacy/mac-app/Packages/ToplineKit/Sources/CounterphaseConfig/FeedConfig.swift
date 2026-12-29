// R3-B Out there: `[[feeds]]` in counterphase.toml, and the address rules both the file and the app use. A feed's
// identity is its normalised address (scheme, case, `www.`, default port, fragment, trailing slash and tracking
// parameters ignored; meaningful query parameters such as a channel id kept), so a file entry and a feed added in
// Settings meet on the same row. Article links are canonicalised the same way for de-duplication, on this Mac:
// nothing is followed over the network.

import Foundation

public enum FeedMode: String, Sendable, Codable, CaseIterable { case digest, live }

/// One `[[feeds]]` entry as the file states it. Nil fields are not set by the file, so Settings (or the default) decides.
public struct FeedSpec: Sendable, Hashable, Codable {
    /// As written.
    public var url: String
    public var title: String?
    public var kind: String?
    public var mode: FeedMode?
    public var budgetPerWeek: Int?
    public var mute: [String]?
    public var enabled: Bool?
    /// A folder or group name (OPML folders become labels).
    public var label: String?
    /// Hacker News only: the points a story needs.
    public var minPoints: Int?
    public var line: Int

    public init(url: String, title: String? = nil, kind: String? = nil, mode: FeedMode? = nil, budgetPerWeek: Int? = nil,
                mute: [String]? = nil, enabled: Bool? = nil, label: String? = nil, minPoints: Int? = nil, line: Int = 0) {
        self.url = url; self.title = title; self.kind = kind; self.mode = mode; self.budgetPerWeek = budgetPerWeek; self.mute = mute
        self.enabled = enabled; self.label = label; self.minPoints = minPoints; self.line = line
    }

    /// The file keys this entry sets (for "Set in counterphase.toml" on the matching row).
    public var setFields: Set<String> {
        var out: Set<String> = ["url"]
        if title != nil { out.insert("title") }
        if kind != nil { out.insert("kind") }
        if mode != nil { out.insert("mode") }
        if budgetPerWeek != nil { out.insert("budget_per_week") }
        if mute != nil { out.insert("mute") }
        if enabled != nil { out.insert("enabled") }
        if label != nil { out.insert("label") }
        if minPoints != nil { out.insert("min_points") }
        return out
    }
}

public enum FeedDefaults {
    /// Items a feed may put in front of you in seven days; the rest wait in "Beyond weekly budgets".
    public static let budgetPerWeek = 12
    public static let mode = FeedMode.digest
    /// Hacker News stories below this many points are left out.
    public static let minPoints = 150
    /// Unread items fade after this many days and stop counting. Saved items persist.
    public static let fadeDays = 14
    public static let maxFeeds = 500
    public static let kinds = ["blog", "video", "post", "podcast", "hackernews", "topic", "youtube", "mastodon", "bluesky"]
}

extension ConfigCatalogue {
    /// The keys of one `[[feeds]]` entry, in file order (documentation and the schema; validated in FeedConfigParser).
    public static let feedFields: [SettingSpec] = [
        SettingSpec(["feeds", "url"], .text(maxLength: 2000), nil,
                    "Required. The feed's address, or a profile/channel page Counterphase knows how to turn into one (YouTube channel or playlist, Mastodon @name, Bluesky profile, news.ycombinator.com). No user names or passwords."),
        SettingSpec(["feeds", "title"], .text(maxLength: 120), nil, "The name to show; unset, the feed's own title."),
        SettingSpec(["feeds", "kind"], .choice(FeedDefaults.kinds), nil, "What it is; unset, guessed from the address and the feed."),
        SettingSpec(["feeds", "mode"], .choice(FeedMode.allCases.map(\.rawValue)), .string(FeedDefaults.mode.rawValue),
                    "digest: gathered into the daily digest. live: shown as it arrives."),
        SettingSpec(["feeds", "budget_per_week"], .integer(1...200), .integer(FeedDefaults.budgetPerWeek),
                    "At most this many of its items a week, the best first; the rest wait in Beyond weekly budgets."),
        SettingSpec(["feeds", "mute"], .textList(maxItems: 50, maxLength: 60, pattern: nil), .list([]),
                    "Words that hide an item of this feed when its title or text contains them."),
        SettingSpec(["feeds", "enabled"], .boolean, .bool(true),
                    "false: not fetched and not shown, also when the feed was added in Settings."),
        SettingSpec(["feeds", "label"], .text(maxLength: 60), nil, "A folder name, kept from OPML; shown beside the feed."),
        SettingSpec(["feeds", "min_points"], .integer(1...5000), .integer(FeedDefaults.minPoints),
                    "Hacker News only: stories need at least this many points."),
    ]
}

// MARK: - Addresses

public enum FeedAddress {
    /// Query parameters that only track; dropped from identities and article links.
    static let trackingExact: Set<String> = [
        "fbclid", "gclid", "dclid", "msclkid", "yclid", "mc_cid", "mc_eid", "_hsenc", "_hsmi", "mkt_tok", "igshid", "ref", "ref_src",
        "ref_url", "si", "cmpid", "oly_enc_id", "oly_anon_id", "vero_id", "vero_conv", "wt_mc", "__s", "ss_source", "ncid", "sr_share",
        "spm", "trk", "rss", "s_cid", "campaign_id", "share", "smid", "fsrc", "ito", "cid_source",
    ]
    static let trackingPrefixes = ["utm_", "at_", "pk_", "mtm_", "hsa_", "__hs"]
    /// Query keys that carry a credential: such an address is never exported.
    static let credentialKeys: Set<String> = ["token", "key", "apikey", "api_key", "auth", "access_token", "secret", "password",
                                              "passwd", "pass", "private_token", "sig", "signature"]

    public static func isTracking(_ name: String) -> Bool {
        let n = name.lowercased()
        return trackingExact.contains(n) || trackingPrefixes.contains { n.hasPrefix($0) }
    }

    /// http(s) with a host.
    public static func isWeb(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "") && !(url.host(percentEncoded: false) ?? "").isEmpty
    }

    /// A user name, password or credential-like query parameter.
    public static func hasCredentials(_ text: String) -> Bool {
        guard let c = URLComponents(string: text) else { return false }
        if c.user != nil || c.password != nil { return true }
        return (c.queryItems ?? []).contains { credentialKeys.contains($0.name.lowercased()) }
    }

    /// The identity two addresses share when they are the same feed or article.
    public static func identity(_ text: String) -> String {
        guard var c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), let host = c.host?.lowercased(),
              !host.isEmpty else { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
        let scheme = c.scheme?.lowercased() ?? "https"
        c.scheme = scheme == "http" ? "https" : scheme
        c.host = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        if c.port == 80 || c.port == 443 { c.port = nil }
        c.user = nil; c.password = nil
        c.fragment = nil
        var path = c.percentEncodedPath
        while path.count > 1 && path.hasSuffix("/") { path.removeLast() }
        if path.hasSuffix("/amp") { path.removeLast(4) }
        if path == "/" { path = "" }
        c.percentEncodedPath = path
        let kept = (c.queryItems ?? []).filter { !isTracking($0.name) }.sorted { ($0.name, $0.value ?? "") < ($1.name, $1.value ?? "") }
        c.queryItems = kept.isEmpty ? nil : kept
        return c.string ?? text
    }
}

// MARK: - Parsing `[[feeds]]`

enum FeedConfigParser {
    static let fieldNames = ConfigCatalogue.feedFields.map { $0.path[1] }

    /// The specs of a `feeds` node, and every issue found. Specs are returned only for entries without errors.
    static func parse(_ node: TOMLNode, keyPosition: TOMLPosition) -> ([FeedSpec], [ConfigIssue]) {
        var issues: [ConfigIssue] = []
        func err(_ m: String, _ key: String, _ at: TOMLPosition) { issues.append(ConfigIssue(.error, m, key: key, at: at)) }
        guard case .array(let list) = node.value else {
            err("expected one or more [[feeds]] tables, found \(node.value.typeName)", "feeds", keyPosition)
            return ([], issues)
        }
        if list.count > FeedDefaults.maxFeeds { err("at most \(FeedDefaults.maxFeeds) feeds, found \(list.count)", "feeds", keyPosition) }
        var specs: [FeedSpec] = []
        var seen: [String: Int] = [:]
        for (n, entry) in list.enumerated() {
            let key = "feeds[\(n + 1)]"
            guard case .table(let t) = entry.value else {
                err("each feed is a table ([[feeds]] with url = …), found \(entry.value.typeName)", key, entry.position)
                continue
            }
            let before = issues.count
            var spec = FeedSpec(url: "", line: entry.position.line)
            for name in t.keys {
                let v = t[name]!, at = t.keyPositions[name] ?? v.position, k = "\(key).\(name)"
                switch name {
                case "url":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    let u = s.trimmingCharacters(in: .whitespaces)
                    if u.isEmpty { err("cannot be empty", k, at); continue }
                    if u.count > 2000 || u.contains(where: { $0.isWhitespace || $0.isNewline }) { err("not a single web address", k, at); continue }
                    let withScheme = u.contains("://") ? u : "https://" + u
                    guard let url = URL(string: withScheme), FeedAddress.isWeb(url) else {
                        err("\"\(u)\" is not an http or https address", k, at); continue
                    }
                    if FeedAddress.hasCredentials(withScheme) {
                        err("contains a user name, password or key. Credentials never go in this file; Counterphase cannot use such feeds yet", k, at)
                        continue
                    }
                    spec.url = withScheme
                case "title", "label":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    let s2 = s.trimmingCharacters(in: .whitespaces), max = name == "title" ? 120 : 60
                    if s2.isEmpty { err("cannot be empty", k, at); continue }
                    if s2.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) { err("must be one line of plain text", k, at); continue }
                    if s2.count > max { err("longer than \(max) characters (\(s2.count))", k, at); continue }
                    if name == "title" { spec.title = s2 } else { spec.label = s2 }
                case "kind":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    guard FeedDefaults.kinds.contains(s) else {
                        let hint = ConfigValidator.suggestion(for: s, among: FeedDefaults.kinds).map { " Did you mean \"\($0)\"?" } ?? ""
                        err("\"\(s)\" is not one of " + FeedDefaults.kinds.joined(separator: ", ") + "." + hint, k, at); continue
                    }
                    spec.kind = s
                case "mode":
                    guard case .string(let s) = v.value else { err("expected \"digest\" or \"live\", found \(v.value.typeName)", k, at); continue }
                    guard let m = FeedMode(rawValue: s) else { err("\"\(s)\" is not one of digest, live.", k, at); continue }
                    spec.mode = m
                case "budget_per_week", "min_points":
                    let range = name == "budget_per_week" ? 1...200 : 1...5000
                    guard case .integer(let i) = v.value else { err("expected an integer, found \(v.value.typeName)", k, at); continue }
                    guard i >= Int64(range.lowerBound), i <= Int64(range.upperBound) else {
                        err("\(i) is outside \(range.lowerBound)–\(range.upperBound)", k, at); continue
                    }
                    if name == "budget_per_week" { spec.budgetPerWeek = Int(i) } else { spec.minPoints = Int(i) }
                case "mute":
                    guard case .array(let words) = v.value else { err("expected a list of strings, found \(v.value.typeName)", k, at); continue }
                    if words.count > 50 { err("at most 50 entries, found \(words.count)", k, at); continue }
                    var out: [String] = []
                    for w in words {
                        guard case .string(let s) = w.value else { err("every entry must be a string, found \(w.value.typeName)", k, w.position); break }
                        let s2 = s.trimmingCharacters(in: .whitespaces)
                        if s2.isEmpty || s2.count > 60 { err("each word must be 1–60 characters", k, w.position); break }
                        if !out.contains(where: { $0.caseInsensitiveCompare(s2) == .orderedSame }) { out.append(s2) }
                    }
                    spec.mute = out
                case "enabled":
                    guard case .bool(let b) = v.value else { err("expected true or false, found \(v.value.typeName)", k, at); continue }
                    spec.enabled = b
                default:
                    let hint = ConfigValidator.suggestion(for: name, among: fieldNames).map { " Did you mean '\($0)'?" } ?? ""
                    err("unknown key in [[feeds]].\(hint)", k, at)
                }
            }
            if spec.url.isEmpty && !t.keys.contains("url") { err("every feed needs a url", key, entry.position) }
            if spec.minPoints != nil, spec.kind != "hackernews",
               !(URL(string: spec.url)?.host(percentEncoded: false) ?? "").contains("ycombinator"),
               !(URL(string: spec.url)?.host(percentEncoded: false) ?? "").contains("hacker-news") {
                issues.append(ConfigIssue(.warning, "min_points applies to Hacker News only; ignored here", key: "\(key).min_points",
                                          at: t.keyPositions["min_points"] ?? entry.position))
            }
            guard issues.count == before || !issues[before...].contains(where: { $0.severity == .error }) else { continue }
            let id = FeedAddress.identity(spec.url)
            if let first = seen[id] {
                err("the same feed as line \(first); list each feed once", "\(key).url", t.keyPositions["url"] ?? entry.position)
                continue
            }
            seen[id] = entry.position.line
            specs.append(spec)
        }
        return (specs, issues)
    }
}
