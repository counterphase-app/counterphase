// Mastodon & Bluesky upgrade (9 December 2026): the clarified card status ("1 public feed" vs "Signed in · 1 feed"),
// "Choose who to follow" (search, Select all for what is shown, already-followed marked, import of the chosen),
// Bluesky's app-password session (tokens in the Keychain only, refresh once, sign out), Mastodon's opt-in "Allow
// replying" scopes, thread parsing for both networks, and review-first replies built only on Send. Fakes only: no
// network, no real Keychain, invented names on example domains.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

enum ThreadFixtures {
    static let access = "acc-SECRET-1", refresh = "ref-SECRET-1"
    static let appPassword = "abcd-efgh-ijkl-mnop"
    static let session = ##"{"accessJwt":"\##(access)","refreshJwt":"\##(refresh)","handle":"ada.bsky.social","did":"did:plc:ada","didDoc":{"id":"did:plc:ada","service":[{"id":"#atproto_pds","type":"AtprotoPersonalDataServer","serviceEndpoint":"https://pds.example.net"}]}}"##

    static func blueskyFollows(_ range: ClosedRange<Int>, cursor: String?) -> String {
        let list = range.map { #"{"did":"did:plc:f\#($0)","handle":"friend\#($0).bsky.social","displayName":"Friend \#($0)"}"# }.joined(separator: ",")
        return #"{"follows":[\#(list)]"# + (cursor.map { #","cursor":"\#($0)""# } ?? "") + "}"
    }

    static func status(_ id: String, acct: String, name: String, html: String, replyTo: String? = nil, replies: Int = 0, cw: String = "") -> String {
        #"{"id":"\#(id)","created_at":"2026-12-08T10:00:00.000Z","in_reply_to_id":\#(replyTo.map { "\"\($0)\"" } ?? "null"),"spoiler_text":"\#(cw)","replies_count":\#(replies),"url":"https://social.example/@x/\#(id)","content":"\#(html)","account":{"id":"9","username":"\#(acct.split(separator: "@").first!)","acct":"\#(acct)","display_name":"\#(name)"}}"#
    }

    static let mastodonStatus = status("100", acct: "ada", name: "Ada Example", html: "<p>Hello <a href=\\\"https://x.example\\\">world</a> &amp; all</p><p>Second line</p>", replies: 2)
    static let mastodonContext = #"{"ancestors":[\#(status("90", acct: "bo@other.example", name: "Bo", html: "<p>Root post</p>"))],"descendants":[\#(status("101", acct: "cy@third.example", name: "", html: "<p>First reply</p>", replyTo: "100")),\#(status("102", acct: "ada", name: "Ada Example", html: "<p>Nested<br>answer</p>", replyTo: "101", cw: "spoilers")),\#(status("103", acct: "dee", name: "Dee", html: "<p>Second reply</p>", replyTo: "100"))]}"#

    static func bskyPost(_ rkey: String, handle: String, text: String, root: String? = nil, replies: Int = 0) -> String {
        let reply = root.map { #","reply":{"root":{"uri":"at://did:plc:root/app.bsky.feed.post/\#($0)","cid":"cid-\#($0)"},"parent":{"uri":"x","cid":"y"}}"# } ?? ""
        return #"{"uri":"at://did:plc:\#(handle.split(separator: ".").first!)/app.bsky.feed.post/\#(rkey)","cid":"cid-\#(rkey)","author":{"did":"did:plc:a","handle":"\#(handle)","displayName":"\#(handle.split(separator: ".").first!.capitalized)"},"record":{"$type":"app.bsky.feed.post","text":"\#(text)","createdAt":"2026-12-08T09:00:00Z"\#(reply)},"replyCount":\#(replies)}"#
    }

    static let bskyThread = """
    {"thread":{"$type":"app.bsky.feed.defs#threadViewPost","post":\(bskyPost("p2", handle: "bo.bsky.social", text: "The post", root: "p1", replies: 2)),
     "parent":{"$type":"app.bsky.feed.defs#threadViewPost","post":\(bskyPost("p1", handle: "root.bsky.social", text: "The root"))},
     "replies":[{"$type":"app.bsky.feed.defs#threadViewPost","post":\(bskyPost("r1", handle: "cy.bsky.social", text: "Reply one", root: "p1")),
                 "replies":[{"$type":"app.bsky.feed.defs#threadViewPost","post":\(bskyPost("r2", handle: "dee.bsky.social", text: "Reply to reply", root: "p1"))}]},
                {"$type":"app.bsky.feed.defs#notFoundPost","uri":"at://gone","notFound":true},
                {"$type":"app.bsky.feed.defs#threadViewPost","post":\(bskyPost("r3", handle: "eve.bsky.social", text: "Reply three", root: "p1"))}]}}
    """
}

// MARK: - Card status

@MainActor @Suite struct SocialCardStatusTests {
    @Test func publicFeedsVersusSignedIn() {
        #expect(SourceCardStatus.social(feeds: 1, signedIn: false, waiting: 0, failing: 0) == .init(count: 1, text: "1 public feed", tone: .ok))
        #expect(SourceCardStatus.social(feeds: 4, signedIn: false, waiting: 0, failing: 0).text == "4 public feeds")
        #expect(SourceCardStatus.social(feeds: 1, signedIn: true, waiting: 0, failing: 0).text == "Signed in · 1 feed")
        #expect(SourceCardStatus.social(feeds: 3, signedIn: true, waiting: 0, failing: 0).text == "Signed in · 3 feeds")
        #expect(SourceCardStatus.social(feeds: 0, signedIn: true, waiting: 0, failing: 0) == .init(count: 0, text: "Signed in", tone: .ok))
        #expect(SourceCardStatus.social(feeds: 0, signedIn: false, waiting: 0, failing: 0).tone == .off)
        #expect(SourceCardStatus.social(feeds: 2, signedIn: true, waiting: 1, failing: 0).tone == .waiting)
        #expect(SourceCardStatus.social(feeds: 2, signedIn: false, waiting: 0, failing: 2).text == "2 not reading")
    }

    @Test func mastodonCardSaysPublicUntilSignedIn() async throws {
        let http = SignInHTTP()
        SignInFixtures.server(http)
        let browser = FakeBrowser()
        let h = try SettingsHarness()
        var s = h.services
        s.sourcesHTTP = http
        s.mastodonWebAuth = browser.webAuth
        let m = SettingsModel(services: s)
        try FeedStore.allow("mastodon.example", in: h.store)
        _ = try FeedStore(h.store.db).add(URL(string: "https://mastodon.example/@jo.rss")!, kind: .post, title: "Jo", now: h.now)
        m.reload()
        #expect(m.cardStatus(.mastodon).text == "1 public feed", "one public RSS feed is not a signed-in account")
        #expect(m.cardStatus(.bluesky).text == "Not set up")
        m.social.mastodonDraft = "@ada@social.example"
        await m.signInMastodon()
        #expect(m.cardStatus(.mastodon) == .init(count: 1, text: "Signed in · 1 feed", tone: .ok))
        await m.signOutMastodon()
        #expect(m.cardStatus(.mastodon).text == "1 public feed")
    }
}

// MARK: - Choose who to follow

@MainActor @Suite struct FollowingPickerTests {
    func list() -> [SourceCandidate] {
        [SourceCandidate(url: URL(string: "https://one.example/@ana.rss"), kind: .post, title: "Ana Müller", detail: "@ana@one.example"),
         SourceCandidate(url: URL(string: "https://two.example/@bo.rss"), kind: .post, title: "Bo", detail: "@bo@two.example"),
         SourceCandidate(url: URL(string: "https://one.example/@cy.rss"), kind: .post, title: "Cy", detail: "@cy@one.example"),
         SourceCandidate(url: nil, kind: .post, title: "Threads person", detail: "@tp@threads.net", problem: "Their server offers no public feed")]
    }

    @Test func searchSelectAllAndFollowedMarked() throws {
        let existing = FeedSource(id: 1, url: URL(string: "https://two.example/@bo.rss")!, title: "Bo", kind: .post)
        var i = SourceImport.following(list(), existing: [existing], section: .mastodon, heading: "Who @me@one.example follows")
        #expect(i.isSocialFollowing && i.chosen.isEmpty)
        #expect(i.candidates.map(\.title) == ["Ana Müller", "Cy", "Threads person"])
        #expect(i.followed.map(\.title) == ["Bo"] && i.already == ["Bo"], "already followed accounts are kept to show, marked")
        #expect(i.visible(matching: "muller").map(\.title) == ["Ana Müller"], "accents and case are ignored")
        #expect(i.visible(matching: "@cy@one").map(\.title) == ["Cy"])
        #expect(i.visible(matching: "one.example").count == 2)
        #expect(i.visibleFollowed(matching: "bo").map(\.title) == ["Bo"] && i.visibleFollowed(matching: "ana").isEmpty)
        i.setAll(true, matching: "one.example")
        #expect(i.chosen.map(\.title) == ["Ana Müller", "Cy"])
        i.setAll(false, matching: "cy")
        #expect(i.chosen.map(\.title) == ["Ana Müller"], "Deselect all touches only what the search shows")
        i.setAll(true, matching: "")
        #expect(i.chosen.count == 2, "an account without a feed is never chosen")
        #expect(!SourceImport(opml: OPMLPreview()).isSocialFollowing)
    }

    @Test func pickedAccountsAreImported() async throws {
        let http = SignInHTTP()
        SignInFixtures.server(http)
        let h = try SettingsHarness()
        var s = h.services
        s.sourcesHTTP = http
        let browser = FakeBrowser()
        s.mastodonWebAuth = browser.webAuth
        let m = SettingsModel(services: s)
        _ = try FeedStore(h.store.db).add(URL(string: "https://remote1.example/@user1.rss")!, kind: .post, title: "User 1", now: h.now)
        m.reload()
        m.openSection(.mastodon)
        m.social.mastodonDraft = "@ada@social.example"
        await m.signInMastodon()
        let i = try #require(m.outThere.pendingImport)
        #expect(i.isSocialFollowing && i.followed.map(\.detail) == ["@user1@remote1.example"] && i.candidates.count == 2)
        m.updateImport { $0.setAll(true, matching: "user3"); $0.hostsTicked = ["remote1.example"] }
        m.confirmImport()
        #expect(m.outThere.pendingImport == nil)
        #expect(m.feeds.map(\.title).sorted() == ["User 1", "User 3"])
        #expect(m.social.connection?.imported == 1)
    }
}

// MARK: - Bluesky sign-in

@MainActor @Suite struct BlueskySignInTests {
    func model(_ http: SignInHTTP) throws -> (SettingsHarness, SettingsModel) {
        let h = try SettingsHarness()
        var s = h.services
        s.sourcesHTTP = http
        return (h, SettingsModel(services: s))
    }

    func server(_ http: SignInHTTP) {
        http.answer("POST", "https://bsky.social/xrpc/com.atproto.server.createSession", .json(ThreadFixtures.session))
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.server.deleteSession", .json("{}"))
        http.answer("GET", BlueskyFollowing.url(actor: "did:plc:ada", cursor: nil).absoluteString, .json(ThreadFixtures.blueskyFollows(1...2, cursor: "c2")))
        http.answer("GET", BlueskyFollowing.url(actor: "did:plc:ada", cursor: "c2").absoluteString, .json(ThreadFixtures.blueskyFollows(3...3, cursor: nil)))
    }

    @Test func signInKeepsTokensNotThePasswordAndReadsFollowsAcrossPages() async throws {
        let http = SignInHTTP()
        server(http)
        let (h, m) = try model(http)
        m.openSection(.bluesky)
        m.social.blueskyDraft = "@Ada.bsky.social"
        m.social.blueskyPasswordDraft = ThreadFixtures.appPassword
        #expect(m.social.canSignInBluesky)
        await m.signInBluesky()

        let create = try #require(http.requests("POST", path: "/xrpc/com.atproto.server.createSession").first)
        #expect(create.jsonBody?["identifier"] as? String == "ada.bsky.social" && create.jsonBody?["password"] as? String == ThreadFixtures.appPassword)
        #expect(create.headers["Content-Type"] == "application/json")
        #expect(m.social.blueskyPasswordDraft.isEmpty, "the app password is cleared at once")

        let c = try #require(m.social.blueskyConnection)
        #expect(c.did == "did:plc:ada" && c.pds == "pds.example.net" && c.at == "@ada.bsky.social")
        let kept = try #require(h.secrets.all["bluesky.session.did:plc:ada"])
        #expect(kept.contains(ThreadFixtures.access) && !kept.contains(ThreadFixtures.appPassword))
        #expect(!h.secrets.all.values.contains { $0.contains(ThreadFixtures.appPassword) }, "the password is never kept")
        let settings = try await h.store.db.read { try String.fetchAll($0, sql: "SELECT value FROM setting") }
        #expect(!settings.contains { $0.contains(ThreadFixtures.access) || $0.contains(ThreadFixtures.appPassword) })

        let i = try #require(m.outThere.pendingImport)
        #expect(i.isSocialFollowing && i.account == "@ada.bsky.social" && i.candidates.map(\.detail) == ["@friend1.bsky.social", "@friend2.bsky.social", "@friend3.bsky.social"])
        #expect(i.chosen.isEmpty)
        m.updateImport { $0.setAll(true, matching: "friend2"); $0.hostsTicked = [BlueskyAddress.host] }
        m.confirmImport()
        #expect(m.feeds.map(\.title) == ["Friend 2"] && m.social.blueskyConnection?.imported == 1)
        #expect(m.cardStatus(.bluesky).text == "Signed in · 1 feed")

        await m.signOutBluesky()
        let delete = try #require(http.requests("POST", path: "/xrpc/com.atproto.server.deleteSession").first)
        #expect(delete.headers["Authorization"] == "Bearer \(ThreadFixtures.refresh)")
        #expect(h.secrets.all["bluesky.session.did:plc:ada"] == nil && m.social.blueskyConnection == nil)
        #expect(m.cardStatus(.bluesky).text == "1 public feed")
    }

    @Test func refusesAnAccountPasswordAndAWrongOne() async throws {
        let http = SignInHTTP()
        let (_, m) = try model(http)
        m.social.blueskyDraft = "ada.bsky.social"
        m.social.blueskyPasswordDraft = "my real password"
        await m.signInBluesky()
        #expect(m.social.bluesky.problem == BlueskySignInError.notAnAppPassword.description && http.requests.isEmpty)
        http.answer("POST", "https://bsky.social/xrpc/com.atproto.server.createSession",
                    ConnectionHTTPResponse(status: 401, data: Data(#"{"error":"AuthenticationRequired"}"#.utf8)))
        m.social.blueskyPasswordDraft = ThreadFixtures.appPassword
        await m.signInBluesky()
        #expect(m.social.bluesky.problem == BlueskySignInError.wrongPassword.description && m.social.blueskyConnection == nil)
    }

    @Test func expiredTokenRefreshesOnce() async throws {
        let http = SignInHTTP()
        let secrets = MemorySecrets()
        let c = BlueskyConnection(handle: "ada.bsky.social", did: "did:plc:ada", pds: "pds.example.net", signedInAt: Date())
        let auth = BlueskySignIn(http: http, keychain: BlueskyKeychain(secrets: secrets))
        try auth.keychain.save(BlueskyTokens(access: "old", refresh: "r-old"), for: c)
        http.answer("POST", "https://pds.example.net/xrpc/x.old", ConnectionHTTPResponse(status: 400, data: Data(#"{"error":"ExpiredToken"}"#.utf8)))
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.server.refreshSession",
                    .json(#"{"accessJwt":"new","refreshJwt":"r-new","handle":"ada.bsky.social","did":"did:plc:ada"}"#))
        final class Flip: @unchecked Sendable { var n = 0 }
        let flip = Flip()
        let r = try await auth.send(c) { token in
            flip.n += 1
            return ConnectionHTTPRequest(method: "POST", url: URL(string: "https://pds.example.net/xrpc/x.\(token)")!, headers: BlueskyAuth.bearer(token))
        }
        #expect(r.status == 404 && flip.n == 2, "retried once, with the new token (the stub answers 404 to it)")
        #expect(http.requests.map(\.url.lastPathComponent) == ["x.old", "com.atproto.server.refreshSession", "x.new"])
        #expect(auth.keychain.tokens(c) == BlueskyTokens(access: "new", refresh: "r-new"))
        #expect(http.requests[1].headers["Authorization"] == "Bearer r-old")
    }
}

// MARK: - Mastodon: Allow replying

@MainActor @Suite struct MastodonReplyScopeTests {
    @Test func scopesAndReRegistration() {
        #expect(MastodonOAuth.scopes == ["read:accounts", "read:statuses", "read:follows"])
        #expect(MastodonOAuth.scopes(replying: true) == ["read:accounts", "read:statuses", "read:follows", "read:search", "write:statuses"])
        let old = MastodonApp(clientID: "c", clientSecret: "s", redirectURI: MastodonOAuth.redirectURI)
        #expect(old.covers(["read:accounts", "read:follows"]) && !old.covers(MastodonOAuth.scopes), "older registrations are registered again")
        let full = MastodonApp(clientID: "c", clientSecret: "s", redirectURI: MastodonOAuth.redirectURI, scopes: MastodonOAuth.scopes(replying: true))
        #expect(full.covers(MastodonOAuth.scopes(replying: true)))
        #expect(MastodonOAuth.grantedScopes(from: Data(#"{"scope":"read:accounts write:statuses"}"#.utf8)) == ["read:accounts", "write:statuses"])
        #expect(MastodonOAuth.grantedScopes(from: Data("{}".utf8)) == nil)
    }

    @Test func allowReplyingAsksWriteScopesAndRetiresTheReadToken() async throws {
        let http = SignInHTTP()
        SignInFixtures.server(http)
        let browser = FakeBrowser()
        let h = try SettingsHarness()
        // An older registration (no scopes recorded) is replaced.
        try h.secrets.set(#"{"clientID":"old","clientSecret":"olds","redirectURI":"dev.mpuricelli.counterphase.mastodon://oauth"}"#, for: "mastodon.app.social.example")
        var s = h.services
        s.sourcesHTTP = http
        s.mastodonWebAuth = browser.webAuth
        let m = SettingsModel(services: s)
        m.social.mastodonDraft = "@ada@social.example"
        await m.signInMastodon()
        let reg = try #require(http.requests("POST", path: "/api/v1/apps").first)
        #expect(reg.formFields["scopes"] == "read:accounts read:statuses read:follows read:search write:statuses")
        let first = try #require(browser.opened.first)
        #expect(query(first, "scope") == "read:accounts read:statuses read:follows", "the first sign-in asks to read only")
        #expect(m.social.connection?.canReply == false)
        m.updateImport { $0.setAll(true); $0.hostsTicked = ["remote0.example", "remote1.example"] }
        m.confirmImport()

        http.answer("POST", "https://social.example/oauth/token",
                    .json(#"{"access_token":"tok-WRITE","token_type":"Bearer","scope":"read:accounts read:statuses read:follows read:search write:statuses"}"#))
        await m.allowMastodonReplies()
        #expect(query(try #require(browser.opened.last), "scope") == "read:accounts read:statuses read:follows read:search write:statuses")
        #expect(http.requests("POST", path: "/api/v1/apps").count == 1, "the registration already covers replying")
        #expect(m.social.connection?.canReply == true && m.social.connection?.imported == 3, "what was counted is kept")
        #expect(h.secrets.all["oauth.mastodon.ada@social.example"] == "tok-WRITE")
        #expect(http.requests("POST", path: "/oauth/revoke").map { $0.formFields["token"] } == [SignInFixtures.token])
        #expect(m.notice?.contains("Send") == true)
    }

    func query(_ url: URL, _ name: String) -> String? {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == name }?.value
    }
}

// MARK: - Threads

@Suite struct SocialThreadParsingTests {
    @Test func postLinks() {
        #expect(SocialPostRef.parse(URL(string: "https://social.example/@ada/113456789")) == .mastodon(instance: "social.example", id: "113456789"))
        #expect(SocialPostRef.parse(URL(string: "https://social.example/users/ada/statuses/42")) == .mastodon(instance: "social.example", id: "42"))
        #expect(SocialPostRef.parse(URL(string: "https://bsky.app/profile/Ada.bsky.social/post/3kabc2xyz")) == .bluesky(actor: "ada.bsky.social", rkey: "3kabc2xyz"))
        #expect(SocialPostRef.parse(URL(string: "https://bsky.app/profile/did:plc:abc/post/3k")) == .bluesky(actor: "did:plc:abc", rkey: "3k"))
        #expect(SocialPostRef.parse(URL(string: "https://social.example/@ada")) == nil)
        #expect(SocialPostRef.parse(URL(string: "https://blog.example/@ada/my-post")) == nil)
        #expect(SocialPostRef.parse(URL(string: "http://social.example/@ada/1")) == nil, "https only")
        #expect(SocialPostRef.parse(URL(string: "https://bsky.app/profile/ada.bsky.social")) == nil)
        #expect(SocialPostRef.parse(nil) == nil)
    }

    @Test func mastodonContextNestsReplies() throws {
        let t = try MastodonThreads.thread(status: Data(ThreadFixtures.mastodonStatus.utf8), context: Data(ThreadFixtures.mastodonContext.utf8), host: "social.example")
        #expect(t.network == .mastodon && t.host == "social.example")
        #expect(t.focus.text == "Hello world & all\n\nSecond line" && t.focus.handle == "@ada@social.example" && t.focus.replyCount == 2)
        #expect(t.ancestors.map(\.handle) == ["@bo@other.example"] && t.ancestors[0].text == "Root post")
        #expect(t.replies.map(\.id) == ["101", "102", "103"])
        #expect(t.replies.map(\.depth) == [1, 2, 1])
        #expect(t.replies[0].name == "@cy@third.example", "no display name: the handle")
        #expect(t.replies[1].text == "CW: spoilers\n\nNested\nanswer")
        #expect(t.focus.date == Date(timeIntervalSince1970: 1_796_724_000))
        #expect(throws: SocialThreadError.unreadable) { try MastodonThreads.thread(status: Data("[]".utf8), context: Data("{}".utf8), host: "x") }
    }

    @Test func blueskyThreadWithParentsAndNestedReplies() throws {
        let t = try BlueskyThreads.thread(Data(ThreadFixtures.bskyThread.utf8))
        #expect(t.focus.text == "The post" && t.focus.cid == "cid-p2" && t.focus.rootURI == "at://did:plc:root/app.bsky.feed.post/p1")
        #expect(t.focus.url?.absoluteString == "https://bsky.app/profile/bo.bsky.social/post/p2")
        #expect(t.ancestors.map(\.text) == ["The root"] && t.ancestors[0].rootURI == nil)
        #expect(t.replies.map(\.text) == ["Reply one", "Reply to reply", "Reply three"], "a reply that is gone is skipped")
        #expect(t.replies.map(\.depth) == [1, 2, 1])
        #expect(throws: SocialThreadError.notFound) {
            try BlueskyThreads.thread(Data(#"{"thread":{"$type":"app.bsky.feed.defs#notFoundPost","uri":"at://x","notFound":true}}"#.utf8))
        }
    }

    @Test func replyRequests() throws {
        let m = MastodonThreads.replyRequest(instance: "social.example", token: "tok", inReplyTo: "100", text: "@bo@other.example Thanks & yes", key: "k-1")
        #expect(m.method == "POST" && m.url.absoluteString == "https://social.example/api/v1/statuses")
        #expect(m.formFields == ["status": "@bo@other.example Thanks & yes", "in_reply_to_id": "100"])
        #expect(m.headers["Authorization"] == "Bearer tok" && m.headers["Idempotency-Key"] == "k-1")

        let t = try BlueskyThreads.thread(Data(ThreadFixtures.bskyThread.utf8))
        let now = Date(timeIntervalSince1970: 1_796_724_000)
        let b = try #require(BlueskyThreads.replyRequest(pds: "pds.example.net", did: "did:plc:ada", token: "acc", text: "Nice", parent: t.replies[0], now: now))
        #expect(b.url.absoluteString == "https://pds.example.net/xrpc/com.atproto.repo.createRecord" && b.headers["Authorization"] == "Bearer acc")
        let body = try #require(b.jsonBody)
        #expect(body["repo"] as? String == "did:plc:ada" && body["collection"] as? String == "app.bsky.feed.post")
        let record = try #require(body["record"] as? [String: Any])
        #expect(record["text"] as? String == "Nice" && record["$type"] as? String == "app.bsky.feed.post")
        #expect(record["createdAt"] as? String == "2026-12-08T10:00:00.000Z")
        let reply = try #require(record["reply"] as? [String: [String: String]])
        #expect(reply["root"] == ["uri": "at://did:plc:root/app.bsky.feed.post/p1", "cid": "cid-p1"])
        #expect(reply["parent"] == ["uri": "at://did:plc:cy/app.bsky.feed.post/r1", "cid": "cid-r1"])
        // Replying to the root itself: root and parent are the same post.
        let root = try #require(BlueskyThreads.replyRequest(pds: "p", did: "d", token: "t", text: "x", parent: t.ancestors[0], now: now)?.jsonBody?["record"] as? [String: Any])
        let r = try #require(root["reply"] as? [String: [String: String]])
        #expect(r["root"] == r["parent"])
    }

    @Test func draftsAreCheckedBeforeSend() throws {
        #expect(throws: SocialThreadError.empty) { try SocialThreadClient.check("  \n", network: .mastodon) }
        #expect(throws: SocialThreadError.tooLong(300)) { try SocialThreadClient.check(String(repeating: "é", count: 301), network: .bluesky) }
        #expect(try SocialThreadClient.check(String(repeating: "a", count: 500), network: .mastodon).count == 500)
        #expect(try SocialThreadClient.check(" hi ", network: .bluesky) == "hi")
    }

    @Test func composerHelpers() throws {
        let t = try MastodonThreads.thread(status: Data(ThreadFixtures.mastodonStatus.utf8), context: Data(ThreadFixtures.mastodonContext.utf8), host: "social.example")
        #expect(SocialThreadSection.prefill(replyingTo: t.replies[0], network: .mastodon, me: "@ada@social.example") == "@cy@third.example ")
        #expect(SocialThreadSection.prefill(replyingTo: t.focus, network: .mastodon, me: "@ada@social.example") == "", "no mention of yourself")
        #expect(SocialThreadSection.prefill(replyingTo: t.replies[0], network: .bluesky, me: nil) == "")
        var mine = t.replies[0]
        mine.id = "200"; mine.depth = 2
        #expect(SocialThreadSection.inserting(mine, after: t.replies[0], in: t).map(\.id) == ["101", "102", "200", "103"], "after the parent's own replies")
        mine.depth = 1
        #expect(SocialThreadSection.inserting(mine, after: t.focus, in: t).map(\.id) == ["200", "101", "102", "103"])
    }
}

// MARK: - The client, over stubbed HTTP

@MainActor @Suite struct SocialThreadClientTests {
    func client(_ http: SignInHTTP, _ secrets: MemorySecrets, _ store: CounterphaseStore) -> SocialThreadClient {
        SocialThreadClient(http: http, secrets: secrets, store: store, now: { Date(timeIntervalSince1970: 1_796_724_000) }, newKey: { "key-1" })
    }

    func mastodonThread(_ http: SignInHTTP, host: String = "social.example") {
        http.answer("GET", "https://\(host)/api/v1/statuses/100", .json(ThreadFixtures.mastodonStatus))
        http.answer("GET", "https://\(host)/api/v1/statuses/100/context", .json(ThreadFixtures.mastodonContext))
    }

    @Test func readingIsPublicAndReplyingWaitsForPermission() async throws {
        let http = SignInHTTP()
        mastodonThread(http)
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        let c = client(http, secrets, store)
        #expect(c.access(.mastodon) == .signedOut && c.access(.bluesky) == .signedOut)
        let t = try await c.thread(.mastodon(instance: "social.example", id: "100"))
        #expect(t.replies.count == 3 && http.requests.allSatisfy { $0.headers["Authorization"] == nil })
        await #expect(throws: SocialThreadError.signedOut(.mastodon)) { try await c.reply("hi", to: t.focus, in: t) }

        // Signed in without "Allow replying": nothing is sent.
        let me = MastodonConnection(user: "ada", instance: "social.example", accountID: "42", signedInAt: Date(), scopes: MastodonOAuth.scopes)
        try MastodonConnection.save(me, to: store)
        try MastodonKeychain(secrets: secrets).save(token: "tok", for: me)
        #expect(c.access(.mastodon) == .needsPermission("@ada@social.example"))
        let before = http.requests.count
        await #expect(throws: SocialThreadError.needsPermission) { try await c.reply("hi", to: t.focus, in: t) }
        #expect(http.requests.count == before)

        // The reader's own server: read with the token.
        _ = try await c.thread(.mastodon(instance: "social.example", id: "100"))
        #expect(http.requests.last?.headers["Authorization"] == "Bearer tok")
    }

    @Test func mastodonReplyOnYourServerAndFromAnother() async throws {
        let http = SignInHTTP()
        mastodonThread(http)
        mastodonThread(http, host: "other.example")
        http.answer("POST", "https://social.example/api/v1/statuses",
                    .json(ThreadFixtures.status("500", acct: "ada", name: "Ada Example", html: "<p>Thanks</p>", replyTo: "101")))
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        let me = MastodonConnection(user: "ada", instance: "social.example", accountID: "42", signedInAt: Date(), scopes: MastodonOAuth.scopes(replying: true))
        try MastodonConnection.save(me, to: store)
        try MastodonKeychain(secrets: secrets).save(token: "tok", for: me)
        let c = client(http, secrets, store)
        #expect(c.access(.mastodon) == .ready("@ada@social.example"))

        let t = try await c.thread(.mastodon(instance: "social.example", id: "100"))
        let mine = try await c.reply("  @cy@third.example Thanks  ", to: t.replies[0], in: t)
        let post = try #require(http.requests("POST", path: "/api/v1/statuses").last)
        #expect(post.formFields == ["status": "@cy@third.example Thanks", "in_reply_to_id": "101"])
        #expect(post.headers["Authorization"] == "Bearer tok" && post.headers["Idempotency-Key"] == "key-1")
        #expect(mine.id == "500" && mine.depth == 2 && mine.text == "Thanks")

        // A post read from another server is found on yours first.
        let remote = try await c.thread(.mastodon(instance: "other.example", id: "100"))
        #expect(http.requests.last?.headers["Authorization"] == nil, "another server is read without your token")
        let search = MastodonThreads.resolveURL(instance: "social.example", post: try #require(remote.focus.url))
        http.answer("GET", search.absoluteString, .json(#"{"statuses":[{"id":"777"}]}"#))
        _ = try await c.reply("Hello", to: remote.focus, in: remote)
        #expect(http.requests("POST", path: "/api/v1/statuses").last?.formFields["in_reply_to_id"] == "777")
        #expect(search.absoluteString.contains("resolve=true"))

        // Not found there: a plain message, nothing posted.
        http.answer("GET", search.absoluteString, .json(#"{"statuses":[]}"#))
        let posts = http.requests("POST", path: "/api/v1/statuses").count
        await #expect(throws: SocialThreadError.notOnYourServer) { try await c.reply("Hello", to: remote.focus, in: remote) }
        #expect(http.requests("POST", path: "/api/v1/statuses").count == posts)
    }

    @Test func blueskyReadsPubliclyAndRepliesOnThePDS() async throws {
        let http = SignInHTTP()
        http.answer("GET", BlueskyThreads.resolveHandleURL("bo.bsky.social").absoluteString, .json(#"{"did":"did:plc:bo"}"#))
        http.answer("GET", BlueskyThreads.threadURL(uri: "at://did:plc:bo/app.bsky.feed.post/p2").absoluteString, .json(ThreadFixtures.bskyThread))
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.repo.createRecord",
                    .json(#"{"uri":"at://did:plc:ada/app.bsky.feed.post/new1","cid":"cid-new1"}"#))
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        let c = client(http, secrets, store)
        let t = try await c.thread(.bluesky(actor: "bo.bsky.social", rkey: "p2"))
        #expect(t.replies.count == 3 && http.requests.allSatisfy { $0.url.host() == BlueskyAddress.apiHost && $0.headers["Authorization"] == nil })
        await #expect(throws: SocialThreadError.signedOut(.bluesky)) { try await c.reply("hi", to: t.focus, in: t) }

        let me = BlueskyConnection(handle: "ada.bsky.social", did: "did:plc:ada", pds: "pds.example.net", signedInAt: Date())
        try BlueskyConnection.save(me, to: store)
        try BlueskyKeychain(secrets: secrets).save(BlueskyTokens(access: "acc", refresh: "ref"), for: me)
        #expect(c.access(.bluesky) == .ready("@ada.bsky.social"))
        let mine = try await c.reply("Agreed", to: t.focus, in: t)
        let create = try #require(http.requests("POST", path: "/xrpc/com.atproto.repo.createRecord").first)
        let record = try #require(create.jsonBody?["record"] as? [String: Any])
        let reply = try #require(record["reply"] as? [String: [String: String]])
        #expect(reply["parent"]?["uri"] == "at://did:plc:bo/app.bsky.feed.post/p2" && reply["root"]?["cid"] == "cid-p1")
        #expect(mine.id == "at://did:plc:ada/app.bsky.feed.post/new1" && mine.depth == 1)
        #expect(mine.url?.absoluteString == "https://bsky.app/profile/ada.bsky.social/post/new1")

        // A session that cannot be refreshed signs out, and nothing else is tried.
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.repo.createRecord",
                    ConnectionHTTPResponse(status: 400, data: Data(#"{"error":"ExpiredToken"}"#.utf8)))
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.server.refreshSession",
                    ConnectionHTTPResponse(status: 400, data: Data(#"{"error":"ExpiredToken"}"#.utf8)))
        await #expect(throws: SocialThreadError.signedOut(.bluesky)) { try await c.reply("Again", to: t.focus, in: t) }
        #expect(c.access(.bluesky) == .signedOut)
    }

    @Test func goneOrHiddenPostsSayWhy() async throws {
        let http = SignInHTTP()
        http.answer("GET", "https://locked.example/api/v1/statuses/5", ConnectionHTTPResponse(status: 401, data: Data()))
        let c = client(http, MemorySecrets(), try CounterphaseStore.inMemory())
        await #expect(throws: SocialThreadError.notFound) { try await c.thread(.mastodon(instance: "social.example", id: "9")) }
        await #expect(throws: SocialThreadError.needsSignIn("locked.example")) { try await c.thread(.mastodon(instance: "locked.example", id: "5")) }
    }
}
