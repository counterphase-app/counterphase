// Readwise Reader and the Reading list (9 December 2026, release 0.1.2). Pure parts, tested without a network: the
// requests to Readwise's official API, the documents it answers with, what each becomes on the Reading list, the URL
// key that finds an item already saved, and the small settings and sync state kept in the store.
//
// API (https://readwise.io/reader_api, https://readwise.io/api_deets):
//   GET   https://readwise.io/api/v2/auth/            204 when the token is valid
//   GET   https://readwise.io/api/v3/list/            ?location=later&updatedAfter=<ISO>&pageCursor=<cursor>
//                                                    → {"count", "nextPageCursor", "results": [document]}
//   POST  https://readwise.io/api/v3/save/            {"url", "title", "saved_using"} → 201 new or 200 existing, {"id", "url"}
//   PATCH https://readwise.io/api/v3/update/<id>/     {"location": "archive"}
// The token goes in `Authorization: Token <token>` only: never in a URL, never logged. List is limited to 20 requests
// a minute and save/update to 50, with HTTP 429 and Retry-After past that.

import Foundation

public enum ReadwiseAPI {
    public static let host = "readwise.io"
    public static let origin = URL(string: "https://readwise.io")!
    public static let authURL = URL(string: "https://readwise.io/api/v2/auth/")!
    public static let listURL = URL(string: "https://readwise.io/api/v3/list/")!
    public static let saveURL = URL(string: "https://readwise.io/api/v3/save/")!
    /// Where the reader gets a token.
    public static let tokenPage = URL(string: "https://readwise.io/access_token")!
    /// The Keychain account for the token: bound to the exact API origin.
    public static let keychainAccount = "readinglist.readwise@https://readwise.io"
    public static let savedUsing = "Counterphase"
    /// Pages read in one sync before it stops politely; the next sync carries on from the cursor.
    public static let maxPagesPerSync = 5

    public static func updateURL(_ id: String) -> URL {
        let safe = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id
        return URL(string: "https://readwise.io/api/v3/update/\(safe)/")!
    }

    static func request(_ url: URL, method: String = "GET", token: String, body: Data? = nil) -> URLRequest {
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 30)
        r.httpMethod = method
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        r.setValue("Token " + token, forHTTPHeaderField: "Authorization")
        if let body {
            r.httpBody = body
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return r
    }

    /// GET /api/v2/auth/: 204 when the token works.
    public static func verify(token: String) -> URLRequest { request(authURL, token: token) }

    /// GET /api/v3/list/ for one page of a location, changed since `updatedAfter` (ISO 8601), from `cursor`.
    public static func list(token: String, location: String = "later", updatedAfter: String?, cursor: String?) -> URLRequest {
        var c = URLComponents(url: listURL, resolvingAgainstBaseURL: false)!
        var items = [URLQueryItem(name: "location", value: location)]
        if let updatedAfter, !updatedAfter.isEmpty { items.append(URLQueryItem(name: "updatedAfter", value: updatedAfter)) }
        if let cursor, !cursor.isEmpty { items.append(URLQueryItem(name: "pageCursor", value: cursor)) }
        c.queryItems = items
        // `+` in a timezone offset must not read as a space.
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return request(c.url!, token: token)
    }

    /// POST /api/v3/save/ with the page's address and title.
    public static func save(token: String, url: URL, title: String) -> URLRequest {
        var body: [String: String] = ["url": url.absoluteString, "saved_using": savedUsing]
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { body["title"] = t }
        let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        return request(saveURL, method: "POST", token: token, body: data)
    }

    /// PATCH /api/v3/update/<id>/ moving the document to `location` ("archive", "later").
    public static func move(token: String, id: String, to location: String) -> URLRequest {
        let data = try? JSONSerialization.data(withJSONObject: ["location": location], options: [.sortedKeys])
        return request(updateURL(id), method: "PATCH", token: token, body: data)
    }
}

// MARK: - Documents

/// One Reader document, as `/api/v3/list/` gives it. Only the fields the Reading list uses.
public struct ReadwiseDocument: Decodable, Sendable, Hashable {
    public var id: String
    /// Reader's own page for the document.
    public var url: String?
    /// The original page.
    public var sourceURL: String?
    public var title: String?
    public var author: String?
    public var summary: String?
    public var siteName: String?
    public var category: String?
    public var location: String?
    /// ISO date or milliseconds since 1970: Reader has sent both.
    public var publishedDate: String?
    public var savedAt: String?
    public var updatedAt: String?
    public var readingProgress: Double?
    public var notes: String?
    public var imageURL: String?
    public var wordCount: Int?
    /// Set for highlights and notes, which belong to a parent document.
    public var parentID: String?

    enum CodingKeys: String, CodingKey {
        case id, url, title, author, summary, category, location, notes
        case sourceURL = "source_url", siteName = "site_name", publishedDate = "published_date", savedAt = "saved_at"
        case updatedAt = "updated_at", readingProgress = "reading_progress", imageURL = "image_url"
        case wordCount = "word_count", parentID = "parent_id"
    }

    public init(id: String, url: String? = nil, sourceURL: String? = nil, title: String? = nil, author: String? = nil,
                summary: String? = nil, siteName: String? = nil, category: String? = nil, location: String? = nil,
                publishedDate: String? = nil, savedAt: String? = nil, updatedAt: String? = nil, readingProgress: Double? = nil,
                notes: String? = nil, imageURL: String? = nil, wordCount: Int? = nil, parentID: String? = nil) {
        self.id = id; self.url = url; self.sourceURL = sourceURL; self.title = title; self.author = author
        self.summary = summary; self.siteName = siteName; self.category = category; self.location = location
        self.publishedDate = publishedDate; self.savedAt = savedAt; self.updatedAt = updatedAt
        self.readingProgress = readingProgress; self.notes = notes; self.imageURL = imageURL; self.wordCount = wordCount
        self.parentID = parentID
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func text(_ k: CodingKeys) -> String? {
            if let s = try? c.decodeIfPresent(String.self, forKey: k) { return s }
            if let n = try? c.decodeIfPresent(Int64.self, forKey: k) { return String(n) }
            if let d = try? c.decodeIfPresent(Double.self, forKey: k) { return String(Int64(d)) }
            return nil
        }
        guard let id = text(.id), !id.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "no id")
        }
        self.id = id
        url = text(.url); sourceURL = text(.sourceURL); title = text(.title); author = text(.author)
        summary = text(.summary); siteName = text(.siteName); category = text(.category); location = text(.location)
        publishedDate = text(.publishedDate); savedAt = text(.savedAt); updatedAt = text(.updatedAt)
        notes = text(.notes); imageURL = text(.imageURL); parentID = text(.parentID)
        readingProgress = (try? c.decodeIfPresent(Double.self, forKey: .readingProgress)) ?? nil
        wordCount = (try? c.decodeIfPresent(Int.self, forKey: .wordCount)) ?? nil
    }

    /// Highlights and notes are children of a document, never items of their own.
    public var isTopLevel: Bool {
        guard parentID?.isEmpty ?? true else { return false }
        return !["highlight", "note"].contains((category ?? "").lowercased())
    }

    /// The original page, else Reader's own.
    public var pageURL: URL? {
        for s in [sourceURL, url] {
            guard let s, let u = URL(string: s.trimmingCharacters(in: .whitespaces)),
                  let scheme = u.scheme?.lowercased(), scheme == "https" || scheme == "http", u.host != nil else { continue }
            return u
        }
        return nil
    }

    /// The Reading list kind for Reader's category.
    public var kind: SavedKind {
        switch (category ?? "").lowercased() {
        case "video": .video
        case "email": .newsletter
        case "tweet": .post
        case "podcast": .podcast
        default: .article
        }
    }

    public var minutes: Int? {
        guard let w = wordCount, w > 0 else { return nil }
        return max(1, (w + 229) / 230)
    }

    public var saved: Date? { ReadwiseDates.parse(savedAt) }
    public var published: Date? { ReadwiseDates.parse(publishedDate) }
}

/// One page of `/api/v3/list/`.
public struct ReadwisePage: Decodable, Sendable {
    public var results: [ReadwiseDocument]
    public var nextPageCursor: String?

    enum CodingKeys: String, CodingKey { case results, nextPageCursor }

    public init(results: [ReadwiseDocument], nextPageCursor: String?) {
        self.results = results; self.nextPageCursor = nextPageCursor
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // A document that does not decode is skipped, never the whole page.
        var docs: [ReadwiseDocument] = []
        if var list = try? c.nestedUnkeyedContainer(forKey: .results) {
            while !list.isAtEnd {
                if let d = try? list.decode(ReadwiseDocument.self) { docs.append(d) } else { _ = try? list.decode(Skip.self) }
            }
        }
        results = docs
        let next = (try? c.decodeIfPresent(String.self, forKey: .nextPageCursor)) ?? nil
        nextPageCursor = (next?.isEmpty ?? true) ? nil : next
    }

    private struct Skip: Decodable {}

    public static func parse(_ data: Data) -> ReadwisePage? { try? JSONDecoder().decode(ReadwisePage.self, from: data) }
}

/// What `/api/v3/save/` answers.
public struct ReadwiseSaved: Decodable, Sendable, Hashable {
    public var id: String
    public static func parse(_ data: Data) -> ReadwiseSaved? {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        if let s = obj["id"] as? String, !s.isEmpty { return ReadwiseSaved(id: s) }
        if let n = obj["id"] as? Int { return ReadwiseSaved(id: String(n)) }
        return nil
    }
}

public enum ReadwiseDates {
    /// ISO 8601 (with or without fractions or a time), a plain day, or milliseconds since 1970.
    public static func parse(_ s: String?) -> Date? {
        guard let s = s?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        if let n = Double(s), s.allSatisfy({ $0.isNumber || $0 == "." }) {
            return Date(timeIntervalSince1970: n > 100_000_000_000 ? n / 1000 : n)
        }
        let full = ISO8601DateFormatter()
        full.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = full.date(from: s) { return d }
        full.formatOptions = [.withInternetDateTime]
        if let d = full.date(from: s) { return d }
        full.formatOptions = [.withFullDate]
        return full.date(from: String(s.prefix(10)))
    }

    /// The `updatedAfter` value: UTC, seconds.
    public static func string(_ d: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f.string(from: d)
    }
}

// MARK: - Finding the same page

public enum ReadwiseURLKey {
    /// A page's address reduced to what names it: scheme and `www.` dropped, host lowercased, no fragment, no
    /// tracking parameters (`utm_*`, `fbclid`, `gclid`, `ref`), no trailing slash. Nil for anything but http(s).
    public static func key(_ url: URL?) -> String? {
        guard let url, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              var c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              var host = c.host?.lowercased(), !host.isEmpty else { return nil }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        c.fragment = nil
        let tracking: Set<String> = ["fbclid", "gclid", "ref", "ref_src", "mc_cid", "mc_eid"]
        let kept = (c.queryItems ?? []).filter { q in
            let n = q.name.lowercased()
            return !n.hasPrefix("utm_") && !tracking.contains(n)
        }.sorted { ($0.name, $0.value ?? "") < ($1.name, $1.value ?? "") }
        var path = c.percentEncodedPath
        while path.hasSuffix("/") { path.removeLast() }
        var out = host + (c.port.map { ":\($0)" } ?? "") + path
        if !kept.isEmpty {
            out += "?" + kept.map { $0.name + "=" + ($0.value ?? "") }.joined(separator: "&")
        }
        return out
    }

    public static func key(_ s: String?) -> String? { key(s.flatMap { URL(string: $0) }) }
}

// MARK: - Settings and sync state

/// Direction of Readwise Reader sync: pull from Reader's Later, push Counterphase saves/Done, or both.
public enum ReadwiseSyncDirection: String, Codable, Sendable, CaseIterable, Hashable {
    case both
    case pushOnly
    case pullOnly

    public var label: String {
        switch self {
        case .both: "Pull & push"
        case .pushOnly: "Push only"
        case .pullOnly: "Pull only"
        }
    }

    public var pulls: Bool { self == .both || self == .pullOnly }
    public var pushes: Bool { self == .both || self == .pushOnly }
}

/// Settings → Accounts → Readwise Reader: the switch and sync direction. The token itself is in the Keychain.
public struct ReadwiseSettings: Codable, Sendable, Hashable {
    public static let key = "readinglist.readwise"
    /// Master switch for Readwise Reader sync.
    public var enabled: Bool
    /// Whether to pull from Reader's Later, push saves/Done to Reader, or both.
    public var direction: ReadwiseSyncDirection

    public init(enabled: Bool = false, direction: ReadwiseSyncDirection = .both) {
        self.enabled = enabled
        self.direction = direction
    }

    private enum CodingKeys: String, CodingKey { case enabled, direction }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        direction = try c.decodeIfPresent(ReadwiseSyncDirection.self, forKey: .direction) ?? .both
    }
}

/// Where the last sync got to. In `meta`, never `setting`, so it is bookkeeping, not a choice.
public struct ReadwiseSyncState: Codable, Sendable, Hashable {
    public static let key = "readinglist.readwise.state"
    /// Minimum time between automatic syncs.
    public static let interval: TimeInterval = 30 * 60

    /// The last sync that finished without an error.
    public var lastSync: Date?
    /// `updatedAfter` for the next pass: when the last complete pass started.
    public var updatedAfter: String?
    /// A pass stopped at its page cap: where to carry on, and when that pass started.
    public var resumeCursor: String?
    public var passStarted: String?
    /// Items the last sync added.
    public var lastAdded: Int
    /// The last error, in words; nil after a good sync.
    public var lastError: String?
    /// No automatic sync before this: Readwise asked to wait (429, `Retry-After` clamped to `maxWait`), or the last
    /// syncs failed (`backoff`).
    public var waitUntil: Date?
    /// Failed syncs in a row since the last good one; each doubles the wait (`backoff`).
    public var failures: Int
    /// Readwise refused the token (401/403): automatic syncs stop until the reader reconnects or a manual sync works.
    public var tokenRefused: Bool

    /// The longest wait an automatic sync is held for, whatever Readwise asks.
    public static let maxWait: TimeInterval = 6 * 3600
    /// The first wait after a failed sync; each further failure doubles it, up to `maxWait`.
    public static let firstBackoff: TimeInterval = 5 * 60

    public init(lastSync: Date? = nil, updatedAfter: String? = nil, resumeCursor: String? = nil, passStarted: String? = nil,
                lastAdded: Int = 0, lastError: String? = nil, waitUntil: Date? = nil, failures: Int = 0, tokenRefused: Bool = false) {
        self.lastSync = lastSync; self.updatedAfter = updatedAfter; self.resumeCursor = resumeCursor
        self.passStarted = passStarted; self.lastAdded = lastAdded; self.lastError = lastError; self.waitUntil = waitUntil
        self.failures = failures; self.tokenRefused = tokenRefused
    }

    /// States saved before `failures` and `tokenRefused` read as no failures and an accepted token.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        lastSync = try c.decodeIfPresent(Date.self, forKey: .lastSync)
        updatedAfter = try c.decodeIfPresent(String.self, forKey: .updatedAfter)
        resumeCursor = try c.decodeIfPresent(String.self, forKey: .resumeCursor)
        passStarted = try c.decodeIfPresent(String.self, forKey: .passStarted)
        lastAdded = try c.decodeIfPresent(Int.self, forKey: .lastAdded) ?? 0
        lastError = try c.decodeIfPresent(String.self, forKey: .lastError)
        waitUntil = try c.decodeIfPresent(Date.self, forKey: .waitUntil)
        failures = try c.decodeIfPresent(Int.self, forKey: .failures) ?? 0
        tokenRefused = try c.decodeIfPresent(Bool.self, forKey: .tokenRefused) ?? false
    }

    /// The wait after `failures` failed syncs in a row: 5 min, 10, 20, … up to `maxWait`.
    public static func backoff(failures: Int) -> TimeInterval {
        guard failures > 0 else { return 0 }
        return min(firstBackoff * pow(2, Double(min(failures - 1, 20))), maxWait)
    }

    /// Readwise's `Retry-After`, kept between a minute and `maxWait`; without one, the backoff for `failures`.
    public static func wait(retryAfter: TimeInterval?, failures: Int) -> TimeInterval {
        guard let after = retryAfter, after.isFinite else { return max(backoff(failures: failures), 60) }
        return min(max(after, 1), maxWait)
    }

    /// A sync failed: the next automatic one waits (exponentially longer each time), or, for a refused token, none
    /// runs until the reader reconnects.
    public mutating func failed(_ message: String, unauthorised: Bool = false, rateLimited: Bool = false,
                                retryAfter: TimeInterval? = nil, now: Date) {
        if unauthorised {
            tokenRefused = true
            lastError = ReadwiseCopy.tokenRefused
            waitUntil = nil
            return
        }
        failures += 1
        lastError = message
        let wait = rateLimited ? Self.wait(retryAfter: retryAfter, failures: failures) : Self.backoff(failures: failures)
        waitUntil = now.addingTimeInterval(wait)
    }

    /// A good sync: no wait, no failures, the token accepted.
    public mutating func succeeded() {
        lastError = nil
        waitUntil = nil
        failures = 0
        tokenRefused = false
    }

    public func isDue(now: Date) -> Bool {
        if tokenRefused { return false }
        if let w = waitUntil, now < w { return false }
        if resumeCursor != nil { return true }
        guard let last = lastSync else { return true }
        return now.timeIntervalSince(last) >= Self.interval
    }
}

public enum ReadwiseCopy {
    public static let name = "Readwise Reader"
    public static let badge = "Readwise"
    public static let refPrefix = "readwise:"
    public static func ref(_ id: String) -> String { refPrefix + id }
    /// The status while automatic syncs are paused for a refused token.
    public static let tokenRefused = "Token refused — reconnect in Settings"

    /// "Synced 5 min ago · 3 new", "Not synced yet".
    public static func status(_ state: ReadwiseSyncState, now: Date) -> String {
        if state.tokenRefused { return tokenRefused }
        if let e = state.lastError { return e }
        guard let last = state.lastSync else { return "Not synced yet" }
        let mins = Int(now.timeIntervalSince(last) / 60)
        let ago: String
        switch mins {
        case ..<1: ago = "just now"
        case 1..<60: ago = "\(mins) min ago"
        case 60..<(48 * 60): ago = "\(mins / 60) h ago"
        default: ago = "\(mins / 1440) days ago"
        }
        var line = "Synced " + ago
        if state.lastAdded > 0 { line += " · \(state.lastAdded) new" }
        if state.resumeCursor != nil { line += " · more to fetch" }
        return line
    }
}
