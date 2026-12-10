// Threads and replies for Mastodon and Bluesky posts in the Feeds reader (9 December 2026). Reading is public and on
// demand: Mastodon's `GET /api/v1/statuses/:id` and `/context` on the post's own server (with the token only when that
// server is the reader's own), Bluesky's `app.bsky.feed.getPostThread` on the public AppView. Replying is opt-in and
// review-first: only when signed in (Mastodon with "Allow replying"), only after an explicit Send, never automatic.
// Mastodon replies go to the reader's own server (a post from elsewhere is found there first with a resolving search);
// Bluesky replies are `com.atproto.repo.createRecord` on the reader's PDS with `reply.root` and `reply.parent`.

import Foundation
import CounterphaseCore
import CounterphaseStore

public enum SocialNetwork: String, Sendable, Hashable, Codable {
    case mastodon, bluesky

    public var title: String { self == .mastodon ? "Mastodon" : "Bluesky" }
    /// The most a reply may hold (Mastodon's default; Bluesky's limit, in characters as people see them).
    public var limit: Int { self == .mastodon ? 500 : 300 }
}

/// Where a feed item's post lives, from its link.
public enum SocialPostRef: Sendable, Hashable {
    /// `https://social.example/@ada/1234` (or `/users/ada/statuses/1234`): the status id on that server.
    case mastodon(instance: String, id: String)
    /// `https://bsky.app/profile/ada.bsky.social/post/3kxyz`: the author (handle or DID) and the record key.
    case bluesky(actor: String, rkey: String)

    public var network: SocialNetwork { if case .mastodon = self { .mastodon } else { .bluesky } }

    public static func parse(_ url: URL?) -> SocialPostRef? {
        guard let url, url.scheme?.lowercased() == "https", let host = url.host(percentEncoded: false)?.lowercased() else { return nil }
        let parts = url.path(percentEncoded: false).split(separator: "/").map(String.init)
        if host == BlueskyAddress.host || host == "www." + BlueskyAddress.host {
            guard parts.count == 4, parts[0] == "profile", parts[2] == "post", !parts[1].isEmpty, isRecordKey(parts[3]) else { return nil }
            return .bluesky(actor: parts[1].lowercased(), rkey: parts[3])
        }
        guard MastodonAddress.validHost(host) else { return nil }
        if parts.count == 2, parts[0].hasPrefix("@"), parts[0].count > 1, isStatusID(parts[1]) { return .mastodon(instance: host, id: parts[1]) }
        if parts.count == 4, parts[0] == "users", parts[2] == "statuses", isStatusID(parts[3]) { return .mastodon(instance: host, id: parts[3]) }
        return nil
    }

    static func isStatusID(_ s: String) -> Bool { !s.isEmpty && s.count <= 24 && s.allSatisfy(\.isASCII) && s.allSatisfy(\.isNumber) }
    static func isRecordKey(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 64 && s.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) && $0.isASCII || "-_.~:".unicodeScalars.contains($0) }
    }
}

/// One post in a thread, plain text, nothing executable.
public struct SocialPost: Sendable, Hashable, Identifiable {
    public var network: SocialNetwork
    /// Mastodon: the status id on the server it was read from. Bluesky: the AT URI.
    public var id: String
    public var authorName: String
    /// "@ada@social.example" or "@ada.bsky.social".
    public var handle: String
    public var text: String
    public var date: Date?
    public var url: URL?
    /// 0 for the post opened; replies count up from 1.
    public var depth: Int
    public var replyCount: Int
    /// Bluesky: the record's content id, and the thread's root as the record names it (nil when it is the root).
    public var cid: String?
    public var rootURI: String?
    public var rootCID: String?

    public init(network: SocialNetwork, id: String, authorName: String, handle: String, text: String, date: Date?, url: URL?,
                depth: Int = 0, replyCount: Int = 0, cid: String? = nil, rootURI: String? = nil, rootCID: String? = nil) {
        self.network = network; self.id = id; self.authorName = authorName; self.handle = handle; self.text = text; self.date = date
        self.url = url; self.depth = depth; self.replyCount = replyCount; self.cid = cid; self.rootURI = rootURI; self.rootCID = rootCID
    }

    /// The display name, or the handle when there is none.
    public var name: String { authorName.isEmpty ? handle : authorName }
}

public struct SocialThread: Sendable, Hashable {
    public var network: SocialNetwork
    /// The server the Mastodon thread was read from (status ids belong to it); Bluesky's AppView otherwise.
    public var host: String
    /// Oldest first, up to the post's parent.
    public var ancestors: [SocialPost]
    public var focus: SocialPost
    /// Depth-first, in the order the server gave.
    public var replies: [SocialPost]

    public init(network: SocialNetwork, host: String, ancestors: [SocialPost], focus: SocialPost, replies: [SocialPost]) {
        self.network = network; self.host = host; self.ancestors = ancestors; self.focus = focus; self.replies = replies
    }
}

public enum SocialThreadError: Error, Equatable, Sendable, CustomStringConvertible {
    case notFound
    /// The server shows threads only to signed-in apps.
    case needsSignIn(String)
    case refused(host: String, status: Int)
    case unreadable
    case signedOut(SocialNetwork)
    /// Signed in to Mastodon without "Allow replying".
    case needsPermission
    case empty
    case tooLong(Int)
    /// The reader's server could not find the post from another server.
    case notOnYourServer

    public var description: String {
        switch self {
        case .notFound: "This post is gone, or only its author's followers can see it."
        case .needsSignIn(let host): "\(host) shows threads only to signed-in apps."
        case .refused(let host, let status): "\(host) did not answer (HTTP \(status)). Try again in a moment."
        case .unreadable: "The thread could not be read."
        case .signedOut(let n): "Sign in to \(n.title) in Settings → Feeds & Podcasts to reply."
        case .needsPermission: "Allow replying in Settings → Feeds & Podcasts → Mastodon first."
        case .empty: "Write something first."
        case .tooLong(let limit): "That is longer than \(limit) characters."
        case .notOnYourServer: "Your server could not find this post. Open it in the browser to reply."
        }
    }
}

// MARK: - Plain text and dates

enum SocialText {
    /// Mastodon's HTML as plain text: paragraphs and line breaks kept, tags dropped, entities decoded.
    static func plain(_ html: String) -> String {
        var s = html.replacingOccurrences(of: #"(?i)<br\s*/?>"#, with: "\n", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?i)</p>\s*<p[^>]*>"#, with: "\n\n", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?i)<span class="invisible">[^<]*</span>"#, with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?i)<span class="ellipsis">([^<]*)</span>"#, with: "$1…", options: .regularExpression)
        s = s.replacingOccurrences(of: #"<[^>]*>"#, with: "", options: .regularExpression)
        return FeedParser.decodeEntities(s).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }

    static func stamp(_ d: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: d)
    }

    static func id(_ v: Any?) -> String? { (v as? String) ?? (v as? NSNumber)?.stringValue }
}

// MARK: - Mastodon

public enum MastodonThreads {
    /// The most replies kept from one thread.
    public static let maxReplies = 80

    public static func statusURL(instance: String, id: String) -> URL { URL(string: "https://\(instance)/api/v1/statuses/\(id)")! }
    public static func contextURL(instance: String, id: String) -> URL { URL(string: "https://\(instance)/api/v1/statuses/\(id)/context")! }

    /// `GET /api/v2/search` resolving a post's address on the reader's own server.
    public static func resolveURL(instance: String, post: URL) -> URL {
        var c = URLComponents(string: "https://\(instance)/api/v2/search")!
        c.queryItems = [URLQueryItem(name: "q", value: post.absoluteString), URLQueryItem(name: "resolve", value: "true"),
                        URLQueryItem(name: "type", value: "statuses"), URLQueryItem(name: "limit", value: "1")]
        return c.url!
    }

    /// `POST /api/v1/statuses` replying to `inReplyTo` (a status id on `instance`). The idempotency key makes a retried
    /// Send post once.
    public static func replyRequest(instance: String, token: String, inReplyTo: String, text: String, key: String) -> ConnectionHTTPRequest {
        var h = MastodonOAuth.authorised(token)
        h["Idempotency-Key"] = key
        return .form(URL(string: "https://\(instance)/api/v1/statuses")!, [("status", text), ("in_reply_to_id", inReplyTo)], headers: h)
    }

    /// One status as a post; `host` is the server it was read from (for handles without a server part).
    public static func post(_ o: [String: Any], host: String, depth: Int = 0) -> SocialPost? {
        guard let id = SocialText.id(o["id"]), let account = o["account"] as? [String: Any] else { return nil }
        let acct = (account["acct"] as? String) ?? (account["username"] as? String) ?? ""
        let handle = "@" + (acct.contains("@") ? acct : "\(acct)@\(host)")
        let name = ((account["display_name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var text = SocialText.plain((o["content"] as? String) ?? "")
        let warning = ((o["spoiler_text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !warning.isEmpty { text = "CW: \(warning)\n\n" + text }
        let url = ((o["url"] as? String) ?? (o["uri"] as? String)).flatMap(URL.init(string:))
        return SocialPost(network: .mastodon, id: id, authorName: name, handle: handle, text: text,
                          date: SocialText.date(o["created_at"] as? String), url: url, depth: depth,
                          replyCount: (o["replies_count"] as? NSNumber)?.intValue ?? 0)
    }

    /// The status and its context as a thread; replies indented by who they answer.
    public static func thread(status: Data, context: Data, host: String) throws -> SocialThread {
        guard let s = try? JSONSerialization.jsonObject(with: status) as? [String: Any], let focus = post(s, host: host),
              let c = try? JSONSerialization.jsonObject(with: context) as? [String: Any] else { throw SocialThreadError.unreadable }
        let ancestors = ((c["ancestors"] as? [[String: Any]]) ?? []).compactMap { post($0, host: host) }
        var depth: [String: Int] = [focus.id: 0]
        var replies: [SocialPost] = []
        for o in (c["descendants"] as? [[String: Any]]) ?? [] {
            guard replies.count < maxReplies, var p = post(o, host: host) else { continue }
            p.depth = (SocialText.id(o["in_reply_to_id"]).flatMap { depth[$0] } ?? 0) + 1
            depth[p.id] = p.depth
            replies.append(p)
        }
        return SocialThread(network: .mastodon, host: host, ancestors: ancestors, focus: focus, replies: replies)
    }

    /// The first status a resolving search found.
    public static func resolved(_ data: Data) -> String? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let first = (o["statuses"] as? [[String: Any]])?.first else { return nil }
        return SocialText.id(first["id"])
    }
}

// MARK: - Bluesky

public enum BlueskyThreads {
    public static let maxReplies = 80

    public static func resolveHandleURL(_ handle: String) -> URL {
        var c = URLComponents(string: "https://\(BlueskyAddress.apiHost)/xrpc/com.atproto.identity.resolveHandle")!
        c.queryItems = [URLQueryItem(name: "handle", value: handle)]
        return c.url!
    }

    public static func atURI(did: String, rkey: String) -> String { "at://\(did)/app.bsky.feed.post/\(rkey)" }

    public static func threadURL(uri: String) -> URL {
        var c = URLComponents(string: "https://\(BlueskyAddress.apiHost)/xrpc/app.bsky.feed.getPostThread")!
        c.queryItems = [URLQueryItem(name: "uri", value: uri), URLQueryItem(name: "depth", value: "6"),
                        URLQueryItem(name: "parentHeight", value: "20")]
        return c.url!
    }

    /// The web address of an AT URI's post.
    public static func webURL(uri: String, handle: String) -> URL? {
        guard let rkey = uri.split(separator: "/").last else { return nil }
        return URL(string: "https://\(BlueskyAddress.host)/profile/\(handle)/post/\(rkey)")
    }

    public static func post(_ view: [String: Any], depth: Int = 0) -> SocialPost? {
        guard let p = view["post"] as? [String: Any], let uri = p["uri"] as? String, let author = p["author"] as? [String: Any] else { return nil }
        let handle = (author["handle"] as? String) ?? (author["did"] as? String) ?? ""
        let record = (p["record"] as? [String: Any]) ?? [:]
        let root = (record["reply"] as? [String: Any])?["root"] as? [String: Any]
        return SocialPost(network: .bluesky, id: uri,
                          authorName: ((author["displayName"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                          handle: "@" + handle, text: ((record["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                          date: SocialText.date((record["createdAt"] as? String) ?? (p["indexedAt"] as? String)),
                          url: webURL(uri: uri, handle: handle), depth: depth,
                          replyCount: (p["replyCount"] as? NSNumber)?.intValue ?? 0, cid: p["cid"] as? String,
                          rootURI: root?["uri"] as? String, rootCID: root?["cid"] as? String)
    }

    public static func thread(_ data: Data) throws -> SocialThread {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let t = o["thread"] as? [String: Any] else {
            throw SocialThreadError.unreadable
        }
        guard let focus = post(t) else { throw SocialThreadError.notFound }   // notFoundPost, blockedPost
        var ancestors: [SocialPost] = []
        var parent = t["parent"] as? [String: Any]
        while let view = parent, let p = post(view) { ancestors.insert(p, at: 0); parent = view["parent"] as? [String: Any] }
        var replies: [SocialPost] = []
        func walk(_ views: [[String: Any]], depth: Int) {
            for v in views where replies.count < maxReplies {
                guard let p = post(v, depth: depth) else { continue }
                replies.append(p)
                walk((v["replies"] as? [[String: Any]]) ?? [], depth: depth + 1)
            }
        }
        walk((t["replies"] as? [[String: Any]]) ?? [], depth: 1)
        return SocialThread(network: .bluesky, host: BlueskyAddress.apiHost, ancestors: ancestors, focus: focus, replies: replies)
    }

    /// `com.atproto.repo.createRecord` of a reply to `parent`, under the thread's root. A client-chosen `rkey` (one per
    /// draft) makes a retried Send land on the same record instead of posting twice.
    public static func replyRequest(pds: String, did: String, token: String, text: String, parent: SocialPost, now: Date,
                                    rkey: String? = nil) -> ConnectionHTTPRequest? {
        guard let parentCID = parent.cid else { return nil }
        let rootURI = parent.rootURI ?? parent.id, rootCID = parent.rootCID ?? parentCID
        let record: [String: Any] = [
            "$type": "app.bsky.feed.post", "text": text, "createdAt": SocialText.stamp(now),
            "reply": ["root": ["uri": rootURI, "cid": rootCID], "parent": ["uri": parent.id, "cid": parentCID]],
        ]
        var body: [String: Any] = ["repo": did, "collection": "app.bsky.feed.post", "record": record]
        if let rkey { body["rkey"] = rkey }
        return .json(BlueskyAuth.xrpc(pds, "com.atproto.repo.createRecord"), body, headers: BlueskyAuth.bearer(token))
    }

    /// A createRecord refusal that means the record (this draft's `rkey`) already exists: an earlier Send got through.
    static func alreadyPosted(_ r: ConnectionHTTPResponse) -> Bool {
        if r.status == 409 { return true }
        guard r.status == 400, let o = try? JSONSerialization.jsonObject(with: r.data) as? [String: Any] else { return false }
        let text = [o["error"] as? String, o["message"] as? String].compactMap { $0 }.joined(separator: " ").lowercased()
        return text.contains("already exists") || text.contains("recordalreadyexists")
    }
}

/// An atproto TID (timestamp identifier): 13 characters of sortable base32 over microseconds since 1970 and a clock id.
public enum BlueskyTID {
    static let alphabet = Array("234567abcdefghijklmnopqrstuvwxyz")

    public static func make(_ date: Date = Date(), clockID: UInt64 = UInt64.random(in: 0..<1024)) -> String {
        let micros = UInt64(max(0, date.timeIntervalSince1970) * 1_000_000) & ((1 << 53) - 1)
        var v = (micros << 10) | (clockID & 0x3FF)
        var out = [Character](repeating: "2", count: 13)
        for i in stride(from: 12, through: 0, by: -1) { out[i] = alphabet[Int(v & 31)]; v >>= 5 }
        return String(out)
    }

    public static func isValid(_ s: String) -> Bool {
        s.count == 13 && s.allSatisfy { alphabet.contains($0) } && "234567abcdefghij".contains(s.first!)
    }
}

/// One draft's retry identity: the same Mastodon `Idempotency-Key` and Bluesky record key for every Send of that draft,
/// so a Send retried after a timeout posts once. A new draft gets a new one.
public struct SocialReplyKey: Sendable, Hashable {
    public var idempotency: String
    public var rkey: String
    public init(idempotency: String = UUID().uuidString, rkey: String = BlueskyTID.make()) {
        self.idempotency = idempotency; self.rkey = rkey
    }
}

// MARK: - The client the reader uses

/// What the reader may do for a post's network.
public enum SocialReplyAccess: Sendable, Equatable {
    case signedOut
    /// Mastodon, signed in without "Allow replying".
    case needsPermission(String)
    /// Signed in as this handle; replying works.
    case ready(String)
}

public struct SocialThreadClient: Sendable {
    public var http: any ConnectionHTTP
    public var secrets: any SecretWriting
    public var store: CounterphaseStore
    public var now: @Sendable () -> Date
    /// A fresh idempotency key for each draft (tests pass a fixed one).
    public var newKey: @Sendable () -> String

    public init(http: any ConnectionHTTP, secrets: any SecretWriting, store: CounterphaseStore, now: @escaping @Sendable () -> Date = { Date() },
                newKey: @escaping @Sendable () -> String = { UUID().uuidString }) {
        self.http = http; self.secrets = secrets; self.store = store; self.now = now; self.newKey = newKey
    }

    var mastodonKeychain: MastodonKeychain { MastodonKeychain(secrets: secrets) }
    var bluesky: BlueskySignIn { BlueskySignIn(http: http, keychain: BlueskyKeychain(secrets: secrets), now: now, store: store) }

    /// The retry identity for a new draft: the composer keeps it until the reply is sent or dropped.
    public func newReplyKey() -> SocialReplyKey { SocialReplyKey(idempotency: newKey(), rkey: BlueskyTID.make(now())) }

    public func access(_ network: SocialNetwork) -> SocialReplyAccess {
        switch network {
        case .mastodon:
            guard let c = MastodonConnection.load(from: store), mastodonKeychain.token(c) != nil else { return .signedOut }
            return c.canReply ? .ready(c.handle) : .needsPermission(c.handle)
        case .bluesky:
            guard let c = BlueskyConnection.load(from: store), bluesky.keychain.tokens(c) != nil else { return .signedOut }
            return .ready(c.at)
        }
    }

    /// The post's parents and replies, read from its own server (Mastodon) or the public AppView (Bluesky).
    public func thread(_ ref: SocialPostRef) async throws -> SocialThread {
        switch ref {
        case .mastodon(let instance, let id):
            let open = ["Accept": "application/json"]
            // The reader's own server, with a token that may read statuses: their view of it. Sign-ins before 9 December
            // 2026 (scopes nil) were granted no `read:statuses`, so they read publicly.
            if let c = MastodonConnection.load(from: store), c.instance == instance, c.scopes?.contains("read:statuses") == true,
               let token = mastodonKeychain.token(c) {
                do {
                    return try await mastodonThread(instance: instance, id: id, headers: MastodonOAuth.authorised(token))
                } catch SocialThreadError.needsSignIn {
                    // The token was refused (revoked, or scopes narrower than recorded): read it as anyone would, once.
                }
            }
            return try await mastodonThread(instance: instance, id: id, headers: open)
        case .bluesky(let actor, let rkey):
            var did = actor
            if !actor.hasPrefix("did:") {
                let r = try await get(BlueskyThreads.resolveHandleURL(actor), headers: ["Accept": "application/json"], host: BlueskyAddress.apiHost)
                guard let d = (try? JSONSerialization.jsonObject(with: r) as? [String: Any])?["did"] as? String else { throw SocialThreadError.notFound }
                did = d
            }
            let data = try await get(BlueskyThreads.threadURL(uri: BlueskyThreads.atURI(did: did, rkey: rkey)),
                                     headers: ["Accept": "application/json"], host: BlueskyAddress.apiHost)
            return try BlueskyThreads.thread(data)
        }
    }

    func mastodonThread(instance: String, id: String, headers: [String: String]) async throws -> SocialThread {
        let status = try await get(MastodonThreads.statusURL(instance: instance, id: id), headers: headers, host: instance)
        let context = try await get(MastodonThreads.contextURL(instance: instance, id: id), headers: headers, host: instance)
        return try MastodonThreads.thread(status: status, context: context, host: instance)
    }

    func get(_ url: URL, headers: [String: String], host: String) async throws -> Data {
        let r = try await http.get(url, headers: headers)
        if r.status == 404 || (r.status == 400 && BlueskyAuth.errorName(r.data) == "NotFound") { throw SocialThreadError.notFound }
        if r.status == 400 && host == BlueskyAddress.apiHost { throw SocialThreadError.notFound }
        if r.status == 401 || r.status == 403 { throw SocialThreadError.needsSignIn(host) }
        guard (200..<300).contains(r.status) else { throw SocialThreadError.refused(host: host, status: r.status) }
        return r.data
    }

    /// Checks a draft before Send: not empty, within the network's limit.
    public static func check(_ text: String, network: SocialNetwork) throws -> String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { throw SocialThreadError.empty }
        if t.count > network.limit { throw SocialThreadError.tooLong(network.limit) }
        return t
    }

    /// Posts `text` as a reply to `post` in `thread`, after the reader pressed Send. Returns the reply as posted. Pass the
    /// draft's `key` on every Send of the same draft, so a retry cannot post twice; without one, each call is a new draft.
    public func reply(_ text: String, to post: SocialPost, in thread: SocialThread, key: SocialReplyKey? = nil) async throws -> SocialPost {
        let body = try Self.check(text, network: thread.network)
        let key = key ?? newReplyKey()
        switch thread.network {
        case .mastodon:
            guard let c = MastodonConnection.load(from: store), let token = mastodonKeychain.token(c) else { throw SocialThreadError.signedOut(.mastodon) }
            guard c.canReply else { throw SocialThreadError.needsPermission }
            let target: String
            if c.instance == thread.host {
                target = post.id
            } else {
                guard let address = post.url else { throw SocialThreadError.notOnYourServer }
                let r = try await http.get(MastodonThreads.resolveURL(instance: c.instance, post: address), headers: MastodonOAuth.authorised(token))
                if r.status == 401 { throw SocialThreadError.signedOut(.mastodon) }
                if r.status == 403 { throw SocialThreadError.needsPermission }
                guard (200..<300).contains(r.status), let id = MastodonThreads.resolved(r.data) else { throw SocialThreadError.notOnYourServer }
                target = id
            }
            let r = try await http.send(MastodonThreads.replyRequest(instance: c.instance, token: token, inReplyTo: target, text: body, key: key.idempotency))
            if r.status == 401 { throw SocialThreadError.signedOut(.mastodon) }
            if r.status == 403 { throw SocialThreadError.needsPermission }
            if r.status == 404 { throw SocialThreadError.notOnYourServer }
            guard (200..<300).contains(r.status) else { throw SocialThreadError.refused(host: c.instance, status: r.status) }
            var mine = (try? JSONSerialization.jsonObject(with: r.data) as? [String: Any]).flatMap { MastodonThreads.post($0, host: c.instance) }
                ?? SocialPost(network: .mastodon, id: "", authorName: c.displayName, handle: c.handle, text: body, date: now(), url: nil)
            mine.depth = post.depth + 1
            return mine
        case .bluesky:
            guard let c = BlueskyConnection.load(from: store) else { throw SocialThreadError.signedOut(.bluesky) }
            let stamp = now()
            let rkey = key.rkey
            guard BlueskyThreads.replyRequest(pds: c.pds, did: c.did, token: "", text: body, parent: post, now: stamp, rkey: rkey) != nil else {
                throw SocialThreadError.unreadable
            }
            let r: ConnectionHTTPResponse
            do {
                r = try await bluesky.send(c) {
                    BlueskyThreads.replyRequest(pds: c.pds, did: c.did, token: $0, text: body, parent: post, now: stamp, rkey: rkey)!
                }
            } catch BlueskySignInError.refused(let status) {
                throw SocialThreadError.refused(host: c.pds, status: status)   // a passing refusal: still signed in
            } catch is BlueskySignInError {
                throw SocialThreadError.signedOut(.bluesky)
            }
            let ownURI = BlueskyThreads.atURI(did: c.did, rkey: rkey)
            let o: [String: Any]
            if (200..<300).contains(r.status) {
                o = (try? JSONSerialization.jsonObject(with: r.data) as? [String: Any]) ?? [:]
            } else if BlueskyThreads.alreadyPosted(r) {
                o = ["uri": ownURI]   // an earlier Send of this draft got through
            } else {
                throw SocialThreadError.refused(host: c.pds, status: r.status)
            }
            let uri = (o["uri"] as? String) ?? ownURI
            return SocialPost(network: .bluesky, id: uri, authorName: "", handle: c.at, text: body, date: stamp,
                              url: BlueskyThreads.webURL(uri: uri, handle: c.handle), depth: post.depth + 1, cid: o["cid"] as? String,
                              rootURI: post.rootURI ?? post.id, rootCID: post.rootCID ?? post.cid)
        }
    }
}
