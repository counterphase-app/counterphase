// R3-D Out there sources: the sections Settings → Out there is organised by, the address rules for Mastodon and
// Bluesky profiles, "Import who you follow" (Mastodon's and Bluesky's public APIs, paginated, no sign-in), and the
// files people export from elsewhere (Mastodon's following CSV, Google Takeout's YouTube subscriptions.csv).
// Everything here is pure or behind `ConnectionHTTP`; nothing is stored until the reader confirms a preview.

import Foundation
import CounterphaseConfig

// MARK: - Sections

/// One source card in Settings → Out there.
public enum OutThereSection: String, Sendable, CaseIterable, Identifiable, Hashable {
    case feeds, podcasts, mastodon, bluesky, youtube, topics, grok, hackernews, telegramChannels, telegramMessages, newsletters
    public var id: String { rawValue }

    /// Sections offered in Settings → Feeds & Podcasts, in grid order (Telegram is deferred until tested in a future
    /// release). Podcasts sits beside Feeds so shows are easy to find.
    public static let visible: [OutThereSection] = [.feeds, .podcasts, .youtube, .mastodon, .bluesky, .topics, .grok, .hackernews, .newsletters]

    public var title: String {
        switch self {
        case .feeds: "Feeds"
        case .podcasts: "Podcasts"
        case .mastodon: "Mastodon"
        case .bluesky: "Bluesky"
        case .youtube: "YouTube"
        case .topics: "Topics and alerts"
        case .grok: "X (via Grok)"
        case .hackernews: "Hacker News"
        case .telegramChannels: "Telegram channels"
        case .telegramMessages: "Telegram messages"
        case .newsletters: "Newsletters"
        }
    }

    /// The hover text on the card: what it connects.
    public var help: String {
        switch self {
        case .feeds: "RSS, Atom and JSON Feed: blogs, Substack, Ghost and Medium. Paste a feed or a website, or import an OPML file."
        case .podcasts: "Shows you follow. Search by name, paste a podcast app's link, or bring your shows over from Apple Podcasts, Overcast, Pocket Casts, Spotify and others."
        case .mastodon: "Public posts of Mastodon accounts, as their profile feeds. Import who you follow, or a following CSV."
        case .bluesky: "Public posts of Bluesky accounts, as their profile feeds. Import who you follow."
        case .youtube: "New videos from channels, as YouTube's own channel feeds. Import your subscriptions from Google Takeout. Videos play in the reader, in YouTube's privacy-enhanced player, only when you press Play."
        case .topics: "Follow a topic through Google News or Bing News, or paste a Google Alerts feed."
        case .grok: "Follow X accounts and research topics on X (and the web) using xAI's Grok with your own xAI API key. Counterphase supports X only through Grok."
        case .hackernews: "Hacker News front page stories over a points threshold, from its official API."
        case .telegramChannels: "Public Telegram channels, read from their web preview while you stay signed out. Unofficial reader, personal use."
        case .telegramMessages: "Who is waiting on you in Telegram chats and groups, read-only."
        case .newsletters: "Mailing lists already in your mail, read on this Mac."
        }
    }

    /// Sources read without an official API, or whose terms restrict AI use: labelled in Settings.
    public var provenance: SourceProvenance? {
        switch self {
        case .telegramChannels: .telegramChannel
        case .telegramMessages: .telegramMessages
        case .grok: .grokResearch
        default: nil
        }
    }

    public var symbol: String {
        switch self {
        case .feeds: "dot.radiowaves.up.forward"
        case .podcasts: "headphones"
        case .mastodon: "bubble.left.and.text.bubble.right"
        case .bluesky: "cloud"
        case .youtube: "play.rectangle"
        case .topics: "magnifyingglass"
        case .grok: "sparkle.magnifyingglass"
        case .hackernews: "flame"
        case .telegramChannels: "paperplane"
        case .telegramMessages: "paperplane.circle"
        case .newsletters: "envelope.open"
        }
    }

    /// The section a followed feed belongs to: the file's `kind` first, then its address.
    public static func of(_ f: FeedSource) -> OutThereSection {
        switch f.fileSpec?.kind {
        case "mastodon": return .mastodon
        case "bluesky": return .bluesky
        case "youtube": return .youtube
        case "topic": return .topics
        default: break
        }
        if f.isLocal { return .newsletters }
        if GrokResearchFeeds.isTopicURL(f.url) { return .grok }
        if ConnectionAddress.handles(f.url) { return .telegramChannels }
        switch f.effectiveKind {
        case .hackernews: return .hackernews
        case .topic: return .topics
        case .newsletter: return .newsletters
        case .podcast: return .podcasts
        default: break
        }
        if TopicFeed.isTopic(f.url) { return .topics }
        if f.host == "bsky.app" { return .bluesky }
        if f.host.hasSuffix("youtube.com") { return .youtube }
        if MastodonAddress.isProfileFeed(f.url) { return .mastodon }
        return .feeds
    }
}

// MARK: - Addresses

public enum SourceAddress {
    /// http → https. Counterphase only fetches over https (the app allows no plain-http loads), so an http address is
    /// tried as https; almost every feed host serves both.
    public static func upgraded(_ url: URL) -> URL {
        guard url.scheme?.lowercased() == "http", var c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        c.scheme = "https"
        if c.port == 80 { c.port = nil }
        return c.url ?? url
    }
}

public enum MastodonAddress {
    public struct Account: Sendable, Hashable {
        public var user: String
        public var instance: String
        public var handle: String { "@\(user)@\(instance)" }
        public var feed: URL { URL(string: "https://\(instance)/@\(user).rss")! }
    }

    /// `@name@instance`, `name@instance`, `https://instance/@name`, `…/@name.rss` or `…/users/name`.
    public static func parse(_ input: String) -> Account? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty, !s.contains(" ") else { return nil }
        if !s.contains("/") {
            if s.hasPrefix("@") { s.removeFirst() }
            let parts = s.split(separator: "@", omittingEmptySubsequences: false).map(String.init)
            guard parts.count == 2, valid(user: parts[0]), validHost(parts[1]) else { return nil }
            return Account(user: parts[0], instance: parts[1].lowercased())
        }
        let withScheme = s.contains("://") ? s : "https://" + s
        guard let c = URLComponents(string: withScheme), let host = c.host?.lowercased(), validHost(host) else { return nil }
        let parts = c.path.split(separator: "/").map(String.init)
        if parts.count == 1, parts[0].hasPrefix("@") {
            var user = String(parts[0].dropFirst())
            if user.hasSuffix(".rss") { user.removeLast(4) }
            guard valid(user: user) else { return nil }
            return Account(user: user, instance: host)
        }
        if parts.count == 2, parts[0] == "users", valid(user: parts[1]) { return Account(user: parts[1], instance: host) }
        return nil
    }

    static func valid(user: String) -> Bool {
        !user.isEmpty && user.count <= 64 && user.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "." || $0 == "-") }
    }

    /// A public DNS name only: no IP literals, localhost, `.local` or other private-network names (PublicHost).
    static func validHost(_ host: String) -> Bool { PublicHost.isPublic(host) }

    /// A Mastodon profile feed: `https://host/@name.rss`.
    public static func isProfileFeed(_ url: URL) -> Bool {
        let parts = url.path(percentEncoded: false).split(separator: "/")
        return parts.count == 1 && parts[0].hasPrefix("@") && parts[0].hasSuffix(".rss")
    }
}

public enum BlueskyAddress {
    public static let host = "bsky.app"
    public static let apiHost = "public.api.bsky.app"

    /// `@name.bsky.social`, `name.example.org`, a `did:plc:` id, or `bsky.app/profile/…`. Returns the handle or did.
    public static func parse(_ input: String) -> String? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("@") { s.removeFirst() }
        if s.lowercased().hasPrefix("did:") {
            return s.count <= 120 && s.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == ":" || $0 == "." || $0 == "_" || $0 == "-") }) ? s : nil
        }
        let lower = s.lowercased()
        for prefix in ["https://bsky.app/profile/", "http://bsky.app/profile/", "bsky.app/profile/"] where lower.hasPrefix(prefix) {
            let rest = s.dropFirst(prefix.count).split(separator: "/").first.map(String.init) ?? ""
            return parse(rest)
        }
        guard s.contains("."), !s.contains("/"), MastodonAddress.validHost(s) else { return nil }
        return s.lowercased()
    }

    public static func feed(_ actor: String) -> URL { URL(string: "https://bsky.app/profile/\(actor)/rss")! }
}

// MARK: - Import who you follow

/// One account or channel an import offers, before the reader picks.
public struct SourceCandidate: Sendable, Hashable, Identifiable {
    /// The feed's identity; also the selection key.
    public var id: String
    public var url: URL?
    public var kind: FeedURL.Kind
    public var title: String
    /// A handle or host, shown beside the title.
    public var detail: String
    /// A folder (OPML) to keep as the feed's label.
    public var label: String
    /// Why it cannot be added, when `url` is nil.
    public var problem: String?

    public init(url: URL?, kind: FeedURL.Kind, title: String, detail: String, label: String = "", problem: String? = nil) {
        self.url = url; self.kind = kind; self.title = title; self.detail = detail; self.label = label; self.problem = problem
        id = url.map { FeedAddress.identity($0.absoluteString) } ?? "x:" + detail
    }

    public var host: String { url?.host(percentEncoded: false)?.lowercased() ?? "" }
}

public enum SourceImportError: Error, Equatable, CustomStringConvertible, Sendable {
    case accountNotFound(String)
    case privateList(String)
    case refused(host: String, status: Int)
    case unreadable(String)
    /// The server no longer accepts the sign-in (revoked on the server, or the app was removed there).
    case signedOut(String)

    public var description: String {
        switch self {
        case .accountNotFound(let a): "\(a) was not found. Check the spelling and the server."
        case .privateList(let a): "\(a) keeps who they follow private, or the server only shares it with signed-in apps. Export your following list as a file instead and drop it here."
        case .refused(let host, let status): "\(host) did not answer (HTTP \(status)). Try again later."
        case .unreadable(let why): "The answer could not be read (\(why))."
        case .signedOut(let a): "\(a)'s server no longer accepts Counterphase's sign-in. Sign in again."
        }
    }
}

public enum MastodonFollowing {
    public static let pageSize = 80
    public static let maxPages = 40

    public static func lookupURL(_ a: MastodonAddress.Account) -> URL {
        var c = URLComponents(string: "https://\(a.instance)/api/v1/accounts/lookup")!
        c.queryItems = [URLQueryItem(name: "acct", value: a.user)]
        return c.url!
    }

    public static func followingURL(instance: String, id: String) -> URL {
        URL(string: "https://\(instance)/api/v1/accounts/\(id)/following?limit=\(pageSize)")!
    }

    /// The `rel="next"` address of a Link header.
    public static func nextLink(_ header: String?) -> URL? {
        guard let header else { return nil }
        for part in header.split(separator: ",") {
            let bits = part.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
            guard let first = bits.first, first.hasPrefix("<"), first.hasSuffix(">"),
                  bits.dropFirst().contains(where: { $0.replacingOccurrences(of: " ", with: "") == "rel=\"next\"" || $0 == "rel=next" }) else { continue }
            return URL(string: String(first.dropFirst().dropLast()))
        }
        return nil
    }

    /// One page of accounts as candidates. Remote accounts on other Mastodon servers get their own server's feed;
    /// Bluesky accounts bridged into Mastodon get their Bluesky feed; other software without profile feeds is listed
    /// but cannot be picked.
    public static func candidates(_ data: Data) throws -> [SourceCandidate] {
        guard let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { throw SourceImportError.unreadable("not a list of accounts") }
        return list.compactMap { o in
            guard let acct = o["acct"] as? String else { return nil }
            let username = (o["username"] as? String) ?? acct.split(separator: "@").first.map(String.init) ?? acct
            let name = ((o["display_name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let title = name.isEmpty ? username : name
            let profile = (o["url"] as? String).flatMap(URL.init(string:))
            let handle = "@" + acct
            if acct.hasSuffix("@bsky.brid.gy") {
                let actor = String(acct.dropLast("@bsky.brid.gy".count))
                return SourceCandidate(url: BlueskyAddress.feed(actor), kind: .post, title: title, detail: "@" + actor + " (Bluesky)")
            }
            if let profile, let account = MastodonAddress.parse(profile.absoluteString), !nonMastodonHosts.contains(account.instance) {
                return SourceCandidate(url: account.feed, kind: .post, title: title, detail: account.handle)
            }
            return SourceCandidate(url: nil, kind: .post, title: title, detail: handle, problem: "Their server offers no public feed")
        }
    }

    static let nonMastodonHosts: Set<String> = ["threads.net", "www.threads.net", "bsky.brid.gy", "fed.brid.gy", "web.brid.gy"]

    /// Looks the account up, then reads every page of who it follows (up to 40 pages of 80). Each request goes to the
    /// account's own server, disclosed before the reader asks. No sign-in: a server that hides the list answers
    /// `privateList`, and signing in (`MastodonSignIn`) reads it anyway.
    public static func fetch(_ account: MastodonAddress.Account, http: any ConnectionHTTP) async throws -> [SourceCandidate] {
        let headers = ["Accept": "application/json"]
        let r = try await http.get(lookupURL(account), headers: headers)
        if r.status == 404 { throw SourceImportError.accountNotFound(account.handle) }
        if r.status == 401 || r.status == 403 { throw SourceImportError.privateList(account.handle) }
        guard (200..<300).contains(r.status) else { throw SourceImportError.refused(host: account.instance, status: r.status) }
        guard let o = try? JSONSerialization.jsonObject(with: r.data) as? [String: Any], let id = (o["id"] as? String) ?? (o["id"] as? NSNumber)?.stringValue else {
            throw SourceImportError.unreadable("no account id")
        }
        let followingCount = (o["following_count"] as? NSNumber)?.intValue ?? 0
        return try await pages(instance: account.instance, id: id, handle: account.handle, followingCount: followingCount,
                               headers: headers, http: http)
    }

    /// Every page of who account `id` follows, with `headers` on each request (a bearer token when signed in). Pages
    /// are only followed on the same, disclosed server.
    static func pages(instance: String, id: String, handle: String, followingCount: Int, headers: [String: String],
                      http: any ConnectionHTTP) async throws -> [SourceCandidate] {
        let signedIn = headers["Authorization"] != nil
        var out: [SourceCandidate] = []
        var seen = Set<String>()
        var next: URL? = followingURL(instance: instance, id: id)
        var pages = 0
        while let url = next, pages < maxPages {
            guard url.host(percentEncoded: false)?.lowercased() == instance, url.scheme == "https" else { break }
            let page = try await http.get(url, headers: headers)
            if page.status == 401 && signedIn { throw SourceImportError.signedOut(handle) }
            if page.status == 401 || page.status == 403 { throw SourceImportError.privateList(handle) }
            guard (200..<300).contains(page.status) else { throw SourceImportError.refused(host: instance, status: page.status) }
            let batch = try candidates(page.data)
            for c in batch where seen.insert(c.id).inserted { out.append(c) }
            pages += 1
            next = batch.isEmpty ? nil : nextLink(page.header("link"))
        }
        if out.isEmpty, followingCount > 0, !signedIn { throw SourceImportError.privateList(handle) }
        return out
    }
}

/// Bluesky's follows are public, so a handle is enough. AT Protocol OAuth is deferred until something private is needed
/// (the home timeline, lists): see the note at the top of SocialSignIn.swift.
public enum BlueskyFollowing {
    public static let pageSize = 100
    public static let maxPages = 50

    public static func url(actor: String, cursor: String?) -> URL {
        var c = URLComponents(string: "https://\(BlueskyAddress.apiHost)/xrpc/app.bsky.graph.getFollows")!
        c.queryItems = [URLQueryItem(name: "actor", value: actor), URLQueryItem(name: "limit", value: String(pageSize))]
        if let cursor { c.queryItems?.append(URLQueryItem(name: "cursor", value: cursor)) }
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return c.url!
    }

    public static func page(_ data: Data) throws -> (follows: [SourceCandidate], cursor: String?) {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let list = o["follows"] as? [[String: Any]] else {
            throw SourceImportError.unreadable("no follows")
        }
        let follows = list.compactMap { f -> SourceCandidate? in
            guard let handle = (f["handle"] as? String) ?? (f["did"] as? String) else { return nil }
            let actor = handle == "handle.invalid" ? (f["did"] as? String ?? handle) : handle
            let name = ((f["displayName"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return SourceCandidate(url: BlueskyAddress.feed(actor), kind: .post, title: name.isEmpty ? actor : name, detail: "@" + actor)
        }
        let cursor = (o["cursor"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        return (follows, cursor)
    }

    /// Every page of who `actor` follows, from Bluesky's public AppView (no sign-in; the one disclosed host).
    public static func fetch(_ actor: String, http: any ConnectionHTTP) async throws -> [SourceCandidate] {
        var out: [SourceCandidate] = []
        var seen = Set<String>()
        var cursor: String?
        for _ in 0..<maxPages {
            let r = try await http.get(url(actor: actor, cursor: cursor), headers: ["Accept": "application/json"])
            if r.status == 400 || r.status == 404 { throw SourceImportError.accountNotFound("@" + actor) }
            guard (200..<300).contains(r.status) else { throw SourceImportError.refused(host: BlueskyAddress.apiHost, status: r.status) }
            let p = try page(r.data)
            for c in p.follows where seen.insert(c.id).inserted { out.append(c) }
            guard let next = p.cursor, !p.follows.isEmpty, next != cursor else { break }
            cursor = next
        }
        return out
    }
}

// MARK: - Files from elsewhere

public enum CSVText {
    /// RFC 4180 rows: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF, a leading BOM.
    public static func rows(_ text: String) -> [[String]] {
        var rows: [[String]] = [], row: [String] = [], field = ""
        var quoted = false, atFieldStart = true
        var chars = text.unicodeScalars.makeIterator()
        var pending: Unicode.Scalar? = nil
        func next() -> Unicode.Scalar? { if let p = pending { pending = nil; return p }; return chars.next() }
        while let c = next() {
            if quoted {
                if c == "\"" {
                    let n = next()
                    if n == "\"" { field.unicodeScalars.append("\"") } else { quoted = false; pending = n }
                } else { field.unicodeScalars.append(c) }
                continue
            }
            switch c {
            case "\u{FEFF}" where rows.isEmpty && row.isEmpty && field.isEmpty: continue
            case "\"" where atFieldStart: quoted = true; atFieldStart = false
            case ",": row.append(field); field = ""; atFieldStart = true
            case "\r": continue
            case "\n":
                row.append(field); field = ""; atFieldStart = true
                if !(row.count == 1 && row[0].isEmpty) { rows.append(row) }
                row = []
            default: field.unicodeScalars.append(c); atFieldStart = false
            }
        }
        if !field.isEmpty || !row.isEmpty { row.append(field); rows.append(row) }
        return rows.map { $0.map { $0.trimmingCharacters(in: .whitespaces) } }
    }
}

public enum ExportedFollows {
    public enum Format: Sendable, Equatable { case mastodon, youtubeTakeout }

    /// Mastodon's "Follows" CSV (Preferences → Import and export → Data exports): `Account address,Show boosts,…`, or the
    /// older file with one address per line.
    public static func mastodon(_ text: String) -> [SourceCandidate] {
        var out: [SourceCandidate] = [], seen = Set<String>()
        for row in CSVText.rows(text) {
            guard let first = row.first, !first.lowercased().hasPrefix("account address") else { continue }
            guard let a = MastodonAddress.parse(first) else { continue }
            let c = a.instance == "bsky.brid.gy"
                ? SourceCandidate(url: BlueskyAddress.feed(a.user), kind: .post, title: a.user, detail: "@" + a.user + " (Bluesky)")
                : SourceCandidate(url: a.feed, kind: .post, title: a.user, detail: a.handle)
            if seen.insert(c.id).inserted { out.append(c) }
        }
        return out
    }

    /// Google Takeout → YouTube → subscriptions/subscriptions.csv: `Channel Id,Channel Url,Channel Title`.
    public static func youtubeTakeout(_ text: String) -> [SourceCandidate] {
        let rows = CSVText.rows(text)
        guard let header = rows.first?.map({ $0.lowercased() }) else { return [] }
        let idCol = header.firstIndex { $0.hasPrefix("channel id") } ?? 0
        let titleCol = header.firstIndex { $0.hasPrefix("channel title") || $0 == "title" } ?? 2
        let hasHeader = header.contains { $0.hasPrefix("channel") }
        var out: [SourceCandidate] = [], seen = Set<String>()
        for row in rows.dropFirst(hasHeader ? 1 : 0) {
            guard row.count > idCol else { continue }
            let id = row[idCol]
            guard id.hasPrefix("UC"), id.count == 24 else { continue }
            let title = row.count > titleCol ? row[titleCol] : id
            let c = SourceCandidate(url: YouTubeAddress.feed(channelID: id), kind: .video, title: title.isEmpty ? id : title, detail: "youtube.com/channel/\(id)")
            if seen.insert(c.id).inserted { out.append(c) }
        }
        return out
    }

    /// Which export a dropped CSV is, from its header.
    public static func format(_ text: String) -> Format? {
        let head = String(text.prefix(400)).lowercased()
        if head.contains("channel id") || head.contains("channel url") { return .youtubeTakeout }
        if head.contains("account address") { return .mastodon }
        if let first = CSVText.rows(String(text.prefix(2000))).first?.first, MastodonAddress.parse(first) != nil, !first.contains("/") { return .mastodon }
        return nil
    }
}
