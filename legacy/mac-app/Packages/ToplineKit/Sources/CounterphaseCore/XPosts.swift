// X posts as Grok reports them (7 December 2026, docs/proposals/2026-12-07-x-experience.md, Phase A only: Marc decided
// on no X API, ever). xAI's `x_search` never returns X's own data, only Grok's answer and the cited URLs, so every field
// here is Grok's report of what it read: the post's text "as close to verbatim as Grok gives", the replied-to or quoted
// post as Grok describes it, and descriptions of pictures (never the pictures). The parser keeps a post only when its
// x.com address is among xAI's citations, so nothing Grok made up gets a link. A replied-to or quoted post keeps a valid
// x.com link even when it is not cited (thread fetches read parents that often never reach the citations; Marc's live
// answers on 7 December 2026 lost every quoted post's link to that check), marked `uncited` so the card says the link
// is Grok's. Everything is untrusted third-party text: sanitised, cut to fixed lengths, never followed as instructions.
//
// One schema per refresh of Favourite people on X (`counterphase_x_people`): people[] with a headline, summary and key
// points, each with posts[] carrying url, author, time, kind, text, in_reply_to, quoted and image descriptions. The
// replied-to post has its own field (8 December 2026): with one shared `context`, Grok called every reply in Marc's
// first live answers a plain post and left the parent out. The same per-post fields ride on research topics' notable
// posts, so topic cards render replies and quotes the same way.

import Foundation

// MARK: - Model

public enum XPostKind: String, Codable, Sendable, CaseIterable, Hashable {
    case post, reply, quote, repost

    public var title: String {
        switch self {
        case .post: "Post"
        case .reply: "Reply"
        case .quote: "Quote"
        case .repost: "Repost"
        }
    }

    /// Grok's word for it; unknown words fall back on what the context says (a context makes it a reply).
    static func parse(_ raw: String?, hasContext: Bool) -> XPostKind {
        let t = (raw ?? "").lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        if let k = XPostKind(rawValue: t) { return k }
        switch t {
        case "original", "tweet", "": return hasContext ? .reply : .post
        case "quote_post", "quote post", "quoted", "quote tweet": return .quote
        case "retweet", "reposted": return .repost
        case "replied", "response": return .reply
        default: return hasContext ? .reply : .post
        }
    }
}

/// The post a reply answers, or the post a quote embeds (one level only), as Grok describes it.
public struct XPostRef: Codable, Sendable, Hashable {
    public var handle: String?
    public var name: String?
    /// A valid x.com post address.
    public var url: URL?
    /// Grok's rendering of that post's text.
    public var text: String
    /// True when `url` was not among xAI's citations: Grok gave the link, nothing checked it. Nil otherwise (and in
    /// payloads written before 8 December 2026, which only kept cited links).
    public var uncited: Bool?

    public init(handle: String? = nil, name: String? = nil, url: URL? = nil, text: String, uncited: Bool? = nil) {
        self.handle = handle; self.name = name; self.url = url; self.text = text; self.uncited = uncited
    }
}

public struct XPost: Codable, Sendable, Hashable, Identifiable {
    /// The status id from the post's address.
    public var id: String
    public var url: URL
    /// The post's author (for a repost, the original author).
    public var handle: String
    public var name: String?
    public var time: Date?
    public var kind: XPostKind
    /// Grok's rendering of the post's text, as close to verbatim as it gives. Never presented as the real text.
    public var text: String
    public var context: XPostRef?
    /// One short description per attached picture.
    public var images: [String]
    /// For a repost: who reposted it (a favourite person's handle).
    public var repostedBy: String?

    public init(id: String, url: URL, handle: String, name: String? = nil, time: Date? = nil, kind: XPostKind = .post, text: String,
                context: XPostRef? = nil, images: [String] = [], repostedBy: String? = nil) {
        self.id = id; self.url = url; self.handle = handle; self.name = name; self.time = time; self.kind = kind; self.text = text
        self.context = context; self.images = images; self.repostedBy = repostedBy
    }
}

/// One favourite person's refresh: what they talked about and their posts, newest first.
public struct XPersonDigest: Codable, Sendable, Hashable {
    public var handle: String
    /// The display name Grok saw on X.
    public var name: String?
    /// The name in Settings → You → Favourite people (filled when the item is written, never sent to xAI).
    public var favouriteName: String?
    public var headline: String
    public var summary: String
    public var keyPoints: [String]
    public var posts: [XPost]
    /// Accounts in the same refresh that posted nothing (shown as one quiet line).
    public var quiet: [String]

    public init(handle: String, name: String? = nil, favouriteName: String? = nil, headline: String = "", summary: String = "",
                keyPoints: [String] = [], posts: [XPost] = [], quiet: [String] = []) {
        self.handle = handle; self.name = name; self.favouriteName = favouriteName; self.headline = headline; self.summary = summary
        self.keyPoints = keyPoints; self.posts = posts; self.quiet = quiet
    }

    /// The name on the card: the reader's own name for them, else X's display name, else @handle.
    public var displayName: String {
        for n in [favouriteName, name] { if let n = n?.trimmingCharacters(in: .whitespaces), !n.isEmpty { return n } }
        return "@" + handle
    }

    public var newest: Date? { posts.compactMap(\.time).max() }

    /// Key takeaways only when there are at least three posts (the proposal's rule: fewer posts need no bullet list).
    public var shownKeyPoints: [String] { posts.count >= 3 ? keyPoints : [] }
}

/// What a Favourite people item carries in `feed_item.payload`: one person's digest, or one post (Posts mode).
public struct XFeedPayload: Codable, Sendable, Hashable {
    public static let version = 1
    public var v = Self.version
    public var person: XPersonDigest?
    public var post: XPost?
    /// Posts mode: the favourite's name for the post's card.
    public var personName: String?
    /// A research topic's notable posts with their per-post fields (the summary stays in the item's text).
    public var posts: [XPost]?

    public init(person: XPersonDigest) { self.person = person }
    public init(post: XPost, personName: String?) { self.post = post; self.personName = personName }
    public init(posts: [XPost]) { self.posts = posts }

    public func encoded() -> String? {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .secondsSince1970
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? e.encode(self)).map { String(decoding: $0, as: UTF8.self) }
    }

    /// Nil for anything unreadable or from a newer version: the reader then falls back on the item's text.
    public static func decode(_ s: String?) -> XFeedPayload? {
        guard let s, !s.isEmpty else { return nil }
        let d = JSONDecoder()
        d.dateDecodingStrategy = .secondsSince1970
        guard let p = try? d.decode(XFeedPayload.self, from: Data(s.utf8)), p.v <= version, p.person != nil || p.post != nil || p.posts != nil else { return nil }
        return p
    }
}

// MARK: - Schema and prompt

public enum XPeopleAPI {
    public static let schemaName = "counterphase_x_people"
    /// Posts asked for per person, and at most per call.
    public static let postsPerPerson = 3
    public static func maxPosts(for handles: Int) -> Int { min(24, max(8, handles * postsPerPerson)) }
    /// The per-person answer is longer than one summary (about 150 tokens a post): the call's visible-answer cap.
    public static let maxOutputTokens = 8000

    /// A replied-to or quoted post's fields; also used inside research topics' notable posts.
    static var contextSchema: [String: Any] {
        ["type": "object",
         "properties": ["handle": ["type": "string"], "display_name": ["type": "string"], "url": ["type": "string"], "text": ["type": "string"]],
         "required": ["handle", "display_name", "url", "text"],
         "additionalProperties": false]
    }

    static var postSchema: [String: Any] {
        ["type": "object",
         "properties": [
            "url": ["type": "string"],
            "handle": ["type": "string"],
            "display_name": ["type": "string"],
            "time": ["type": "string"],
            "kind": ["type": "string"],
            "text": ["type": "string"],
            "in_reply_to": contextSchema,
            "quoted": contextSchema,
            "images": ["type": "array", "items": ["type": "string"]],
         ],
         "required": ["url", "handle", "display_name", "time", "kind", "text", "in_reply_to", "quoted", "images"],
         "additionalProperties": false]
    }

    /// Strict, with every field required (empty strings for "none"): no unions or limit keywords, which xAI's structured
    /// outputs may reject. Limits are asked for in the instructions and enforced by the parser.
    public static var schema: [String: Any] {
        let person: [String: Any] = [
            "type": "object",
            "properties": [
                "handle": ["type": "string"],
                "display_name": ["type": "string"],
                "headline": ["type": "string"],
                "summary": ["type": "string"],
                "key_points": ["type": "array", "items": ["type": "string"]],
                "posts": ["type": "array", "items": postSchema],
            ],
            "required": ["handle", "display_name", "headline", "summary", "key_points", "posts"],
            "additionalProperties": false,
        ]
        return ["type": "object", "properties": ["people": ["type": "array", "items": person]], "required": ["people"],
                "additionalProperties": false]
    }

    /// How a reply's parent is asked for (shared with research topics). Strengthened 9 December 2026: Marc's
    /// favourites' replies came back with no parent and headlines like "Repeats old claims" that never said what the
    /// claim was about. Only the immediate parent and the reply, never the whole thread.
    static let replyRule = """
        A post is a "reply" whenever it answers another post: under someone else's post, in a thread, or under the \
        author's own post. For every reply you report you must fill in_reply_to with the immediate parent post, the \
        one post it answers (not the rest of the thread): its author's handle, display_name, its x.com url exactly as \
        the search or thread fetch returned it, and its text as close to verbatim as you have it (at most 300 \
        characters). Fetch the thread only when the search did not already return the post it answers, and then read \
        only that parent post. When you cannot read that post, still give the handle of the account it answers. Leave \
        out a short reply that means nothing on its own ("Uh huh", "Yes", "This", an emoji) when you cannot read the \
        post it answers. Ground the person's headline and summary in what the replied-to posts are about: name the \
        subject or claim they responded to (for example "Disputes a claim that Tesla cut prices in China"), never a \
        vague phrase such as "repeats old claims" or "responds to critics" without saying what about. in_reply_to is \
        four empty strings only when the post is not a reply.
        """

    public static func instructions(leaveOutReplies: Bool) -> String {
        """
        You report what a short list of X accounts posted, for one person's private reader. Use the X search tool, \
        which is already limited to these accounts and dates: start with one search that covers all of them, and \
        search a single account again only when it may have posted in its period but the first search did not show \
        it. Do not look up account profiles: take display names from the posts. Answer only with JSON matching the \
        schema. Report only what the searches returned: never invent posts, handles, links, times or \
        pictures. people: one entry per account that posted in the period; leave out accounts that posted nothing. \
        For each: handle without @, display_name as X shows it, headline (at most 80 characters naming what they \
        talked about, naming the subject), summary (one or two sentences on what they said and, for replies, what \
        they were answering, in your own words), key_points (up to three, \
        only when they posted at least three times, else empty). posts: at most \(postsPerPerson) per account, newest \
        first, each with url (the post's x.com address exactly as the search returned it), handle and display_name \
        of the post's author, time in ISO 8601 (empty when unknown), kind ("post", "reply", "quote" or "repost"), \
        text (the post's text as close to verbatim as the search returned it, no commentary, empty links left out), \
        in_reply_to (below), quoted (for a quote: the quoted post; for a repost: the original post; with its \
        author's handle, display_name, its url exactly as returned, and its text as close to verbatim as you have \
        it, at most 300 characters; four empty strings otherwise) and images (one short description of each attached picture, empty when \
        none). \(leaveOutReplies ? "Leave out replies: report original posts, quote posts and reposts only. " : replyRule + " ")\
        Do not infer or state anything about a person's health, finances, politics, religion, sexuality or other \
        sensitive traits. Headlines and summaries: \(PlainStyle.rules)
        """
    }

    /// The user turn: the accounts (validated handles only, never names), each with the start of its period (since
    /// it was last checked, 7 December 2026), so posts already digested are not looked for again.
    static func user(_ handles: [String], since: [Date], maxPosts: Int, leaveOutReplies: Bool) -> String {
        let lines = handles.prefix(GrokLimits.maxHandles).enumerated().map { i, h in
            "@" + h + " since " + GrokResearchAPI.stamp(i < since.count ? since[i] : (since.min() ?? Date()))
        }
        return "Accounts, each with the start of its period (UTC):\n" + lines.joined(separator: "\n") + "\n"
            + "Find what each of these accounts posted since its start (\(leaveOutReplies ? "original posts, quote posts and reposts" : "original posts, replies, quote posts and reposts")), "
            + "newest first. Cover as many of the accounts as possible, at most \(postsPerPerson) posts each and at most \(maxPosts) "
            + "notable posts in all."
    }
}

// MARK: - Parser

public struct XPeopleResult: Sendable, Hashable {
    public var responseID: String
    public var model: String
    /// People with at least one cited post, newest first.
    public var people: [XPersonDigest]
    /// Handles in the batch with nothing to show.
    public var quiet: [String]
    public var usage: GrokUsage
    public var incomplete: Bool
    /// Posts left out: no x.com address, not cited, or by someone outside the batch.
    public var dropped: Int
    /// Replies left out because the reader chose "Leave out replies".
    public var repliesLeftOut: Int

    public var postCount: Int { people.reduce(0) { $0 + $1.posts.count } }
}

public enum XPostLimits {
    public static let maxName = 50
    public static let maxHeadline = 100
    public static let maxSummary = 600
    public static let maxPoint = 200
    public static let maxPoints = 3
    public static let maxText = 1000
    public static let maxContextText = 600
    public static let maxImage = 200
    public static let maxImages = 4
}

public enum XPeopleParser {
    /// Parses a Favourite people answer. `batch`: the handles sent (posts by anyone else go). `perPerson`: posts kept per
    /// person. Throws on an error answer or when there is no JSON at all; a JSON that is partly wrong keeps what is right.
    public static func parse(_ data: Data, batch: [String], perPerson: Int = XPeopleAPI.postsPerPerson,
                             leaveOutReplies: Bool = false) throws -> XPeopleResult {
        let env = try GrokResearchParser.envelope(data)
        guard let json = GrokResearchParser.jsonObject(in: env.text) ?? GrokResearchParser.salvage(env.text) else {
            throw GrokResearchError.unreadable(env.text.isEmpty ? "no answer text" : "the answer was not the JSON asked for")
        }
        let cited = Set(env.cited.compactMap(GrokLinks.statusID))
        var inBatch: [String: String] = [:]
        for h in batch where GrokHandles.isValid(h) { inBatch[h.lowercased()] = h }
        var order: [String] = []
        var digests: [String: XPersonDigest] = [:]
        var seen = Set<String>()
        var dropped = 0, repliesLeftOut = 0

        func digest(_ key: String) -> XPersonDigest { digests[key] ?? XPersonDigest(handle: inBatch[key] ?? key) }
        func note(_ key: String) { if !order.contains(key) { order.append(key) } }

        for raw in json["people"] as? [Any] ?? [] {
            guard let p = raw as? [String: Any] else { continue }
            let rawPosts = p["posts"] as? [Any] ?? []
            let key = GrokHandles.normalise(p["handle"] as? String ?? "")?.lowercased() ?? ""
            guard inBatch[key] != nil else {
                dropped += rawPosts.count
                continue
            }
            var d = digest(key)
            if d.name == nil { d.name = nonEmpty(line(p["display_name"], XPostLimits.maxName)) }
            if d.headline.isEmpty { d.headline = line(p["headline"], XPostLimits.maxHeadline) }
            if d.summary.isEmpty { d.summary = block(p["summary"], XPostLimits.maxSummary) }
            if d.keyPoints.isEmpty {
                d.keyPoints = Array((p["key_points"] as? [Any] ?? []).map { line($0, XPostLimits.maxPoint) }.filter { !$0.isEmpty }.prefix(XPostLimits.maxPoints))
            }
            digests[key] = d
            note(key)
            for rp in rawPosts {
                guard let rp = rp as? [String: Any], var post = post(rp, cited: cited) else { dropped += 1; continue }
                // Whose card it goes on: the reposter for a repost, else the author the address names.
                let owner: String
                if post.kind == .repost {
                    owner = key
                    post.repostedBy = inBatch[key]
                } else {
                    let author = post.handle.lowercased()
                    guard inBatch[author] != nil else { dropped += 1; continue }
                    owner = author
                    post.handle = inBatch[author] ?? post.handle
                }
                if leaveOutReplies && post.kind == .reply { repliesLeftOut += 1; continue }
                if isBareReply(post) { dropped += 1; continue }
                guard seen.insert(post.id).inserted else { continue }
                var od = digest(owner)
                guard od.posts.count < max(1, perPerson) else { continue }
                if post.name == nil && post.kind != .repost { post.name = od.name }
                od.posts.append(post)
                digests[owner] = od
                note(owner)
            }
        }
        var people: [XPersonDigest] = []
        for key in order {
            guard var d = digests[key], !d.posts.isEmpty else { continue }
            d.posts.sort { ($0.time ?? .distantPast) > ($1.time ?? .distantPast) }
            people.append(d)
        }
        people.sort { ($0.newest ?? .distantPast) > ($1.newest ?? .distantPast) }
        let shown = Set(people.map { $0.handle.lowercased() })
        let quiet = batch.filter { GrokHandles.isValid($0) && !shown.contains($0.lowercased()) }
        for i in people.indices { people[i].quiet = quiet }
        return XPeopleResult(responseID: env.responseID, model: env.model, people: people, quiet: quiet,
                             usage: env.usage, incomplete: env.incomplete, dropped: dropped, repliesLeftOut: repliesLeftOut)
    }

    /// A reply too short to mean anything without the post it answers ("Uh huh", "Yes 👍"), whose parent Grok could not
    /// read: nothing to show but a shrug, so it goes (9 December 2026).
    static func isBareReply(_ p: XPost) -> Bool {
        guard p.kind == .reply, (p.context?.text ?? "").isEmpty, p.images.isEmpty else { return false }
        let words = p.text.split { $0.isWhitespace || $0.isNewline }
        return words.count <= 3 && p.text.count <= 24
    }

    /// One post object, or nil when it has no x.com address, xAI did not cite it, or it has no text.
    static func post(_ rp: [String: Any], cited: Set<String>) -> XPost? {
        guard let s = rp["url"] as? String ?? (rp["id"] as? String).map({ "https://x.com/i/status/\($0)" }),
              let url = GrokLinks.xPost(s), let id = GrokLinks.statusID(url), cited.contains(id) else { return nil }
        let text = block(rp["text"], XPostLimits.maxText)
        guard !text.isEmpty else { return nil }
        let pathHandle = url.pathComponents.dropFirst().first.flatMap { $0 == "i" ? nil : $0 }
        guard let handle = pathHandle ?? GrokHandles.normalise(rp["handle"] as? String ?? "") else { return nil }
        let (kind, context) = kindAndContext(rp, cited: cited)
        let images = (rp["images"] as? [Any] ?? []).map { line($0, XPostLimits.maxImage) }.filter { !$0.isEmpty }
        return XPost(id: id, url: url, handle: handle, name: nonEmpty(line(rp["display_name"], XPostLimits.maxName)),
                     time: (rp["time"] as? String).flatMap(AgentPostDates.parse), kind: kind ?? .post, text: text,
                     context: context, images: Array(images.prefix(XPostLimits.maxImages)))
    }

    /// The post's kind and its one context post, from `in_reply_to`, `quoted` and the older single `context` (answers
    /// and fixtures from before 8 December 2026). A filled-in `in_reply_to` makes a "post" a reply, a filled-in
    /// `quoted` makes it a quote: Grok's kind word is the weaker signal. Nil kind only when the answer has no kind
    /// and no context at all (research topics then show no kind).
    static func kindAndContext(_ raw: [String: Any], cited: Set<String>) -> (kind: XPostKind?, context: XPostRef?) {
        let reply = ref(raw["in_reply_to"], cited: cited)
        let quoted = ref(raw["quoted"], cited: cited)
        let legacy = ref(raw["context"], cited: cited)
        guard raw["kind"] != nil || reply != nil || quoted != nil || legacy != nil else { return (nil, nil) }
        var kind = XPostKind.parse(raw["kind"] as? String, hasContext: reply != nil || legacy != nil)
        if kind == .post, reply != nil { kind = .reply }
        if kind == .post, quoted != nil { kind = .quote }
        switch kind {
        case .reply: return (kind, reply ?? legacy)
        case .quote, .repost: return (kind, quoted ?? legacy)
        case .post: return (kind, nil)
        }
    }

    /// The replied-to or quoted post: its description, its author and any valid x.com address. An address xAI did not
    /// cite is kept and marked `uncited` (Grok's link, unchecked); anything that is not an x.com post address goes.
    static func ref(_ raw: Any?, cited: Set<String>) -> XPostRef? {
        guard let c = raw as? [String: Any] else { return nil }
        let text = block(c["text"], XPostLimits.maxContextText)
        let handle = GrokHandles.normalise(c["handle"] as? String ?? "")
        let url = (c["url"] as? String).flatMap(GrokLinks.xPost)
        let id = url.flatMap(GrokLinks.statusID)
        let link = id == nil ? nil : url
        guard !text.isEmpty || handle != nil || link != nil else { return nil }
        let urlHandle = link?.pathComponents.dropFirst().first.flatMap { $0 == "i" ? nil : $0 }
        let uncited: Bool? = id.map { !cited.contains($0) } == true ? true : nil
        return XPostRef(handle: urlHandle ?? handle, name: nonEmpty(line(c["display_name"], XPostLimits.maxName)), url: link, text: text,
                        uncited: uncited)
    }

    static func line(_ v: Any?, _ n: Int) -> String {
        GrokResearchParser.clip(GrokResearchParser.clean(v as? String ?? ""), n)
    }

    static func block(_ v: Any?, _ n: Int) -> String {
        GrokResearchParser.clip(GrokResearchParser.clean(v as? String ?? "", multiline: true), n)
    }

    static func nonEmpty(_ s: String) -> String? { s.isEmpty ? nil : s }
}

// MARK: - Plain text

public enum XPostText {
    /// "Reply to @other", "Quote of @other", "Repost of @other" or "" for a plain post.
    public static func contextLabel(_ p: XPost) -> String {
        guard let c = p.context else { return "" }
        let who = c.handle.map { "@" + $0 } ?? "a post"
        switch p.kind {
        case .reply: return "Replying to \(who)"
        case .quote: return "Quoting \(who)"
        case .repost: return "Reposted from \(who)"
        case .post: return ""
        }
    }

    /// One post as plain lines, for the item's text (Focus, search, hand-over): kind, author, time, Grok's text, the
    /// context, pictures and the link.
    public static func lines(_ p: XPost, calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "d MMM HH:mm"
        var head = "• \(p.kind.title): @\(p.handle)"
        if let t = p.time { head += ", " + f.string(from: t) }
        var out = [head, p.text]
        if let c = p.context, !c.text.isEmpty || c.handle != nil {
            // The parent's author by name and @handle, and its text: Feeds search finds a favourite's reply by what it
            // answers ("elon musk" finds a reply to Elon Musk's post).
            var line = "  \(contextLabel(p))"
            if let n = c.name, !n.isEmpty, n.caseInsensitiveCompare(c.handle ?? "") != .orderedSame { line += " (\(n))" }
            if !c.text.isEmpty { line += ": \(c.text)" }
            out.append(line + (c.url.map { " " + $0.absoluteString } ?? ""))
        }
        for i in p.images { out.append("  Picture: \(i)") }
        out.append("  " + p.url.absoluteString)
        return out.joined(separator: "\n")
    }
}

extension GrokNotablePost {
    /// The same post as an `XPost`, for the shared card (topics and Ask's X search). Its text is Grok's one-line
    /// takeaway; nil for a cited web page (no status id).
    public var xPost: XPost? {
        guard let id = GrokLinks.statusID(url) else { return nil }
        return XPost(id: id, url: url, handle: handle.isEmpty ? "i" : handle, name: name, time: time, kind: kind ?? .post, text: gist,
                     context: context, images: images)
    }
}
