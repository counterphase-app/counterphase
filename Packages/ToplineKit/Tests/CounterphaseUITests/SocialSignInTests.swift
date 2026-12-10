// "Sign in or type your handle" and "Your accounts" (2 December 2026): Mastodon's app registration, the authorise URL
// with PKCE, the code exchange, the Keychain wrapper, the following list read with a bearer token across pages, the
// token kept out of UserDefaults and the database, sign out, Bluesky by handle, and
// every account that is the owner (`OwnAccounts.isMe`, old profiles, "mentions you"). Fakes only: no network, no real
// Keychain, invented names on example domains.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

// MARK: - Fakes

/// Answers by method and full address (then by method and path); records every request with its headers and body.
final class SignInHTTP: ConnectionHTTP, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [String: ConnectionHTTPResponse] = [:]
    private(set) var log: [ConnectionHTTPRequest] = []

    func answer(_ method: String, _ url: String, _ r: ConnectionHTTPResponse) { lock.withLock { answers[method + " " + url] = r } }

    func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        try await send(ConnectionHTTPRequest(url: url, headers: headers))
    }

    func send(_ r: ConnectionHTTPRequest) async throws -> ConnectionHTTPResponse {
        lock.withLock {
            log.append(r)
            let path = (URLComponents(url: r.url, resolvingAgainstBaseURL: false)?.path) ?? ""
            return answers[r.method + " " + r.url.absoluteString] ?? answers[r.method + " " + path]
                ?? ConnectionHTTPResponse(status: 404, data: Data())
        }
    }

    var requests: [ConnectionHTTPRequest] { lock.withLock { log } }
    func requests(_ method: String, path: String) -> [ConnectionHTTPRequest] {
        requests.filter { $0.method == method && $0.url.path() == path }
    }
}

/// The browser sheet: records the authorise URL and answers with a code and the state it was given.
@MainActor final class FakeBrowser {
    var opened: [URL] = []
    var code = "code-123"
    var cancel = false
    var webAuth: MastodonWebAuth {
        { [unowned self] url, scheme in
            self.opened.append(url)
            if self.cancel { throw CancellationError() }
            let state = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "state" }?.value ?? ""
            return URL(string: "\(scheme)://oauth?code=\(self.code)&state=\(state)")!
        }
    }
}

enum SignInFixtures {
    static let token = "tok-SECRET-9f2c"
    static let app = #"{"id":"7","name":"Counterphase","client_id":"cid-1","client_secret":"csecret-1","redirect_uri":"dev.mpuricelli.counterphase.mastodon://oauth"}"#
    static let me = #"{"id":"42","username":"ada","acct":"ada","display_name":"Ada Example","following_count":3}"#

    static func accounts(_ range: ClosedRange<Int>) -> String {
        "[" + range.map { n in
            #"{"id":"\#(n)","username":"user\#(n)","acct":"user\#(n)@remote\#(n % 2).example","display_name":"User \#(n)","url":"https://remote\#(n % 2).example/@user\#(n)"}"#
        }.joined(separator: ",") + "]"
    }

    /// A server that registers, exchanges the code, says who signed in and lists three follows over two pages.
    static func server(_ http: SignInHTTP) {
        http.answer("POST", "https://social.example/api/v1/apps", .json(app))
        http.answer("POST", "https://social.example/oauth/token", .json(#"{"access_token":"\#(token)","token_type":"Bearer","scope":"read:accounts read:follows","created_at":1}"#))
        http.answer("POST", "https://social.example/oauth/revoke", .json("{}"))
        http.answer("GET", "https://social.example/api/v1/accounts/verify_credentials", .json(me))
        let first = "https://social.example/api/v1/accounts/42/following?limit=80"
        let second = "https://social.example/api/v1/accounts/42/following?limit=80&max_id=2"
        http.answer("GET", first, .json(accounts(1...2), link: "<\(second)>; rel=\"next\""))
        http.answer("GET", second, .json(accounts(3...3)))
    }
}

// MARK: - The protocol

@Suite struct MastodonOAuthTests {
    @Test func registrationBody() {
        let r = MastodonOAuth.registrationRequest(instance: "social.example")
        #expect(r.method == "POST" && r.url.absoluteString == "https://social.example/api/v1/apps")
        #expect(r.headers["Content-Type"] == "application/x-www-form-urlencoded")
        let f = r.formFields
        #expect(f["client_name"] == "Counterphase")
        #expect(f["redirect_uris"] == "dev.mpuricelli.counterphase.mastodon://oauth")
        #expect(f["scopes"] == "read:accounts read:statuses read:follows", "reads only by default: no write scope")
        #expect(String(decoding: r.body ?? Data(), as: UTF8.self).contains("scopes=read%3Aaccounts%20read%3Astatuses%20read%3Afollows"))
    }

    @Test func registrationParses() throws {
        let app = try MastodonOAuth.app(from: Data(SignInFixtures.app.utf8))
        #expect(app == MastodonApp(clientID: "cid-1", clientSecret: "csecret-1", redirectURI: MastodonOAuth.redirectURI))
        #expect(throws: (any Error).self) { try MastodonOAuth.app(from: Data(#"{"error":"nope"}"#.utf8)) }
    }

    @Test func authoriseURLCarriesPKCE() throws {
        let app = MastodonApp(clientID: "cid 1", clientSecret: "s", redirectURI: MastodonOAuth.redirectURI)
        // RFC 7636 appendix B's example pair.
        let pkce = MastodonOAuth.PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", state: "st+ate")
        #expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        let url = MastodonOAuth.authorizeURL(instance: "social.example", app: app, pkce: pkce)
        #expect(url.absoluteString.hasPrefix("https://social.example/oauth/authorize?"))
        let q = Dictionary(uniqueKeysWithValues: (URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        #expect(q["client_id"] == "cid 1" && q["response_type"] == "code" && q["redirect_uri"] == MastodonOAuth.redirectURI)
        #expect(q["scope"] == "read:accounts read:statuses read:follows")
        #expect(q["code_challenge"] == pkce.challenge && q["code_challenge_method"] == "S256")
        #expect(q["state"] == "st+ate" && url.absoluteString.contains("state=st%2Bate"), "a + in the state survives the query")
        let fresh = try MastodonOAuth.PKCE.make(), other = try MastodonOAuth.PKCE.make()
        #expect(fresh.verifier.count >= 43 && fresh.verifier != other.verifier && fresh.state != other.state)
    }

    @Test func codeExchange() throws {
        let cb = URL(string: "dev.mpuricelli.counterphase.mastodon://oauth?code=abc&state=s1")!
        #expect(try MastodonOAuth.code(from: cb, state: "s1") == "abc")
        #expect(throws: MastodonSignInError.mismatch) { try MastodonOAuth.code(from: cb, state: "other") }
        #expect(throws: MastodonSignInError.mismatch) { try MastodonOAuth.code(from: URL(string: "evil://oauth?code=abc&state=s1")!, state: "s1") }
        #expect(throws: MastodonSignInError.denied) {
            try MastodonOAuth.code(from: URL(string: "dev.mpuricelli.counterphase.mastodon://oauth?error=access_denied&state=s1")!, state: "s1")
        }
        let app = MastodonApp(clientID: "cid", clientSecret: "sec", redirectURI: MastodonOAuth.redirectURI)
        let r = MastodonOAuth.tokenRequest(instance: "social.example", app: app, code: "abc", verifier: "ver")
        #expect(r.url.absoluteString == "https://social.example/oauth/token" && r.method == "POST")
        #expect(r.formFields == ["grant_type": "authorization_code", "code": "abc", "client_id": "cid", "client_secret": "sec",
                                 "redirect_uri": MastodonOAuth.redirectURI, "code_verifier": "ver", "scope": "read:accounts read:statuses read:follows"])
        #expect(try MastodonOAuth.accessToken(from: Data(#"{"access_token":"t1","token_type":"Bearer"}"#.utf8)) == "t1")
        #expect(throws: (any Error).self) { try MastodonOAuth.accessToken(from: Data(#"{"access_token":"t 1"}"#.utf8)) }
        #expect(throws: (any Error).self) { try MastodonOAuth.accessToken(from: Data(#"{"access_token":"t1","token_type":"mac"}"#.utf8)) }
    }

    @Test func keychainWrapper() throws {
        let secrets = MemorySecrets()
        let k = MastodonKeychain(secrets: secrets)
        #expect(k.app(instance: "social.example") == nil)
        let app = MastodonApp(clientID: "cid", clientSecret: "sec", redirectURI: MastodonOAuth.redirectURI)
        try k.save(app, instance: "social.example")
        #expect(k.app(instance: "social.example") == app && k.app(instance: "other.example") == nil)
        let c = MastodonConnection(user: "ada", instance: "social.example", accountID: "42", signedInAt: Date(timeIntervalSince1970: 0))
        try k.save(token: "t1", for: c)
        #expect(k.token(c) == "t1")
        #expect(Set(secrets.all.keys) == ["mastodon.app.social.example", "oauth.mastodon.ada@social.example"])
        k.deleteToken(c)
        #expect(k.token(c) == nil && k.app(instance: "social.example") == app, "signing out keeps the server's registration")
    }

    @Test func followingWithBearerAcrossPages() async throws {
        let http = SignInHTTP()
        SignInFixtures.server(http)
        let secrets = MemorySecrets()
        let c = MastodonConnection(user: "ada", instance: "social.example", accountID: "42", imported: 5, signedInAt: Date(timeIntervalSince1970: 0))
        try MastodonKeychain(secrets: secrets).save(token: "t1", for: c)
        let signIn = MastodonSignIn(http: http, keychain: MastodonKeychain(secrets: secrets), webAuth: nil)
        let (fresh, list) = try await signIn.following(c)
        #expect(list.map(\.detail) == ["@user1@remote1.example", "@user2@remote0.example", "@user3@remote1.example"])
        #expect(fresh.followingCount == 3 && fresh.imported == 5 && fresh.displayName == "Ada Example")
        #expect(http.requests.count == 3)
        #expect(http.requests.allSatisfy { $0.headers["Authorization"] == "Bearer t1" && $0.url.host() == "social.example" })
    }

    @Test func revokedTokenSignsOut() async throws {
        let http = SignInHTTP()
        http.answer("GET", "https://social.example/api/v1/accounts/verify_credentials", ConnectionHTTPResponse(status: 401, data: Data()))
        let secrets = MemorySecrets()
        let c = MastodonConnection(user: "ada", instance: "social.example", accountID: "42", signedInAt: Date(timeIntervalSince1970: 0))
        try MastodonKeychain(secrets: secrets).save(token: "t1", for: c)
        let signIn = MastodonSignIn(http: http, keychain: MastodonKeychain(secrets: secrets), webAuth: nil)
        await #expect(throws: SourceImportError.signedOut("@ada@social.example")) { try await signIn.following(c) }
    }
}

// MARK: - The shared model in Settings

@MainActor @Suite struct SocialSignInSettingsTests {
    func model(_ http: SignInHTTP, browser: FakeBrowser?) throws -> (SettingsHarness, SettingsModel) {
        let h = try SettingsHarness()
        var s = h.services
        s.sourcesHTTP = http
        s.mastodonWebAuth = browser?.webAuth
        return (h, SettingsModel(services: s))
    }

    @Test func signInImportsAndKeepsTheTokenInTheKeychainOnly() async throws {
        let http = SignInHTTP()
        SignInFixtures.server(http)
        let browser = FakeBrowser()
        let (h, m) = try model(http, browser: browser)
        m.openSection(.mastodon)
        m.social.mastodonDraft = "@ada@social.example"
        await m.signInMastodon()

        // Registered once, signed in with PKCE, exchanged with the verifier that matches the challenge.
        #expect(http.requests("POST", path: "/api/v1/apps").count == 1)
        let opened = try #require(browser.opened.first)
        let challenge = URLComponents(url: opened, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code_challenge" }?.value
        let exchange = try #require(http.requests("POST", path: "/oauth/token").first)
        #expect(exchange.formFields["code"] == "code-123")
        #expect(MastodonOAuth.challenge(for: exchange.formFields["code_verifier"] ?? "") == challenge)

        // Who signed in, and the picker with everyone chosen.
        #expect(m.social.connection?.handle == "@ada@social.example")
        let i = try #require(m.outThere.pendingImport)
        #expect(i.account == "@ada@social.example" && i.chosen.isEmpty && i.pickable.count == 3 && i.section == .mastodon,
                "a following list starts with nothing picked")

        // The token: in the Keychain, nowhere else.
        let token = SignInFixtures.token
        #expect(h.secrets.all["oauth.mastodon.ada@social.example"] == token)
        let settings = try await h.store.db.read { try String.fetchAll($0, sql: "SELECT key || '=' || value FROM setting") }
        #expect(!settings.contains { $0.contains(token) } && settings.contains { $0.hasPrefix("social.mastodon.connection=") })
        let meta = try await h.store.db.read { try String.fetchAll($0, sql: "SELECT value FROM meta") }
        #expect(!meta.contains { $0.contains(token) })
        let defaults = UserDefaults.standard.dictionaryRepresentation().values.map { "\($0)" }
        #expect(!defaults.contains { $0.contains(token) }, "never written to UserDefaults")
        #expect(!(m.social.mastodon.problem ?? "").contains(token) && !(m.notice ?? "").contains(token))

        // Adding counts towards "follows imported".
        m.updateImport { $0.setAll(true); $0.hostsTicked = ["remote0.example", "remote1.example"] }
        m.confirmImport()
        #expect(m.social.connection?.imported == 3)
        #expect(m.social.connection?.line == "Signed in as @ada@social.example · 3 follows imported")
        #expect(m.feeds.count == 3)

        // The handle is the owner's now.
        #expect(OwnerProfile.load(from: h.store)?.handles == ["@ada@social.example"])

        // A second sign-in on the same server reuses the registration.
        await m.signOutMastodon()
        m.social.mastodonDraft = "@ada@social.example"
        await m.signInMastodon()
        #expect(http.requests("POST", path: "/api/v1/apps").count == 1)
    }

    @Test func signOutRevokesAndDeletes() async throws {
        let http = SignInHTTP()
        SignInFixtures.server(http)
        let browser = FakeBrowser()
        let (h, m) = try model(http, browser: browser)
        m.social.mastodonDraft = "@ada@social.example"
        await m.signInMastodon()
        await m.signOutMastodon()
        let revoke = try #require(http.requests("POST", path: "/oauth/revoke").first)
        #expect(revoke.formFields["token"] == SignInFixtures.token && revoke.formFields["client_id"] == "cid-1")
        #expect(h.secrets.all["oauth.mastodon.ada@social.example"] == nil)
        #expect(m.social.connection == nil && MastodonConnection.load(from: h.store) == nil)
    }

    @Test func cancelledSignInChangesNothing() async throws {
        let http = SignInHTTP()
        SignInFixtures.server(http)
        let browser = FakeBrowser()
        browser.cancel = true
        let (h, m) = try model(http, browser: browser)
        m.social.mastodonDraft = "@ada@social.example"
        await m.signInMastodon()
        #expect(m.social.mastodon == .idle && m.social.connection == nil && m.outThere.pendingImport == nil)
        #expect(http.requests("POST", path: "/oauth/token").isEmpty)
        #expect(!h.secrets.all.keys.contains { $0.hasPrefix("oauth.") })
    }

    @Test func noBrowserInThisBuild() async throws {
        let (_, m) = try model(SignInHTTP(), browser: nil)
        m.social.mastodonDraft = "@ada@social.example"
        #expect(!m.social.signInAvailable)
        await m.signInMastodon()
        #expect(m.social.mastodon.problem == MastodonSignInError.unavailable.description)
    }

    @Test func blueskyHandleLeadsToTheImport() async throws {
        let http = SignInHTTP()
        let follows = #"{"follows":[{"did":"did:plc:aa","handle":"one.bsky.social","displayName":"One"},{"did":"did:plc:bb","handle":"two.example.org"}]}"#
        http.answer("GET", BlueskyFollowing.url(actor: "ada.bsky.social", cursor: nil).absoluteString, .json(follows))
        let (h, m) = try model(http, browser: nil)
        m.openSection(.bluesky)
        m.social.blueskyDraft = "https://bsky.app/profile/Ada.bsky.social"
        #expect(m.social.blueskyActor == "ada.bsky.social")
        #expect(m.social.blueskyDisclosure?.contains(BlueskyAddress.apiHost) == true)
        await m.lookUpBluesky()
        let i = try #require(m.outThere.pendingImport)
        #expect(i.section == .bluesky && i.source == "@ada.bsky.social" && i.candidates.map(\.detail) == ["@one.bsky.social", "@two.example.org"])
        #expect(http.requests.allSatisfy { $0.url.host() == BlueskyAddress.apiHost && $0.headers["Authorization"] == nil })
        #expect(OwnerProfile.load(from: h.store)?.handles == ["@ada.bsky.social"])
        m.social.blueskyDraft = "ada"
        #expect(m.social.blueskyActor == nil && m.social.blueskyHint != nil)
    }
}

// MARK: - Your accounts

@Suite struct OwnAccountsTests {
    @Test func oldProfilesDecode() throws {
        let old = #"{"name":"Sam Reader","addresses":["Sam@Example.test"],"language":"en-GB","region":"GB"}"#
        let p = try JSONDecoder().decode(OwnerProfile.self, from: Data(old.utf8))
        #expect(p.handles.isEmpty && p.addresses == ["Sam@Example.test"])
        let round = try JSONDecoder().decode(OwnerProfile.self, from: JSONEncoder().encode(OwnerProfile(name: "S", handles: ["@ada.bsky.social"])))
        #expect(round.handles == ["@ada.bsky.social"])
    }

    @Test func handlesNormalise() {
        #expect(OwnAccounts.handle("@Ada@Social.Example") == "@ada@social.example")
        #expect(OwnAccounts.handle("https://social.example/@ada") == "@ada@social.example")
        #expect(OwnAccounts.handle("social.example/users/ada") == "@ada@social.example")
        #expect(OwnAccounts.handle("Ada.bsky.social") == "@ada.bsky.social")
        #expect(OwnAccounts.handle("@ada.example.org") == "@ada.example.org")
        #expect(OwnAccounts.handle("bsky.app/profile/ada.bsky.social") == "@ada.bsky.social")
        #expect(OwnAccounts.handle("x.com/AdaWrites") == "x:adawrites" && OwnAccounts.handle("https://twitter.com/adawrites") == "x:adawrites")
        #expect(OwnAccounts.handle("github.com/ada-dev") == "github:ada-dev")
        #expect(OwnAccounts.handle("youtube.com/@AdaMakes") == "youtube:@adamakes")
        #expect(OwnAccounts.handle("youtube.com/channel/UCabcdefghijklmnopqrstuv") == "youtube:UCabcdefghijklmnopqrstuv")
        #expect(OwnAccounts.handle("@ada") == nil && OwnAccounts.handle("ada@example.org") == nil && OwnAccounts.handle("") == nil)
        let cleaned = OwnerProfile(addresses: ["A@Example.test", "a@example.test", "not an address"],
                                   handles: ["@Ada@Social.Example", "social.example/@ada", "ada.bsky.social", "nonsense"]).cleaned
        #expect(cleaned.addresses == ["a@example.test"])
        #expect(cleaned.handles == ["@ada@social.example", "@ada.bsky.social"], "handles are normalised and kept apart from addresses")
    }

    @Test func addDetectsWhichItIs() {
        var p = OwnerProfile()
        #expect(p.add("Ada@Example.test") == .email)
        #expect(p.add("@ada@social.example") == .mastodon)
        #expect(p.add("ada.bsky.social") == .bluesky)
        #expect(p.add("x.com/ada") == .x)
        #expect(p.add("@ada") == nil)
        #expect(p.addresses == ["ada@example.test"] && p.handles == ["@ada@social.example", "@ada.bsky.social", "x:ada"])
        p.remove("@ada.bsky.social")
        p.remove("ADA@example.test")
        #expect(p.addresses.isEmpty && p.handles == ["@ada@social.example", "x:ada"])
    }

    @Test func isMe() {
        let p = OwnerProfile(addresses: ["ada@example.test"], handles: ["@ada@social.example", "@ada.bsky.social"])
        #expect(p.isMe("ADA@example.test"))
        #expect(p.isMe("@ada@social.example") && p.isMe("ada@social.example") && p.isMe("https://social.example/@ada"))
        #expect(p.isMe("ada.bsky.social") && p.isMe("@Ada.bsky.social") && p.isMe("bsky.app/profile/ada.bsky.social"))
        #expect(!p.isMe("bob@example.test") && !p.isMe("@bob@social.example") && !p.isMe("@ada") && !p.isMe(""))
        let owner = OwnerIdentity(names: ["Ada Example"], addresses: ["ada@example.test"], handles: ["social.example/@ada"])
        #expect(owner.isMe("@ada@social.example") && owner.isOwn(address: "ada@example.test") && !owner.isMe("bob@example.test"))
    }

    @Test func aMentionOfYourHandleMentionsYou() {
        let you = KnowledgeRecord(id: KnowledgeRecord.ownerID, kind: .interest, says: "You.", origin: .told, created: 0,
                                  interest: InterestBody(name: "you", category: .person,
                                                         aliases: ["@ada@social.example", "social.example/@ada", "x.com/ada", "ada"]))
        let ctx = KnowledgeContext(revision: 1, records: [you])
        // "you" and a one-word alias never match on their own.
        #expect(ctx.index.match([(.body, "Thank you, Ada, see you soon")]).isEmpty)
        var mail = KnownMail(id: 1, itemKey: "id:1", sender: "news@letters.example", subject: "Weekly")
        mail.mentions = KnowledgeReplay.mentions(mail, index: ctx.index, bodyText: "Great thread by @ada@social.example on compost.")
        #expect(mail.mentions.map(\.record) == [KnowledgeRecord.ownerID])
        #expect(KnowledgeEngine.lift(mail, from: .held, in: ctx)?.why == "Suggested: mentions you")

        // Your own post (your handle as its byline) is never suggested as a writer you like.
        var own = KnownMail(id: 2, itemKey: "id:2", sender: "digest@letters.example", subject: "Digest")
        own.mentions = [MentionHit(record: KnowledgeRecord.ownerID, name: "you", category: .person, places: [.author])]
        #expect(KnowledgeEngine.lift(own, from: .held, in: ctx) == nil)
    }

    @MainActor @Test func runtimeIndexesYourHandlesAndSkipsYourOwnNewsletters() throws {
        let store = try CounterphaseStore.inMemory()
        try OwnerProfile(name: "Ada Example", addresses: ["ada@example.test"], handles: ["@ada@social.example"]).save(to: store)
        try store.setSetting(RuntimeStore.favouritesKey, json: Favourites(creators: [
            Creator(match: "ada@example.test|ada example", name: "Ada Example", source: "derived", on: true),
            Creator(match: "rowan@letters.example|rowan vale", name: "Rowan Vale", source: "derived", on: true),
        ]))
        let derived = RuntimeStore(store).derivedInterests()
        #expect(derived.contains { $0.id == KnowledgeRecord.ownerID && $0.interest?.aliases.contains("social.example/@ada") == true })
        #expect(derived.contains { $0.id == "fav:rowan@letters.example|rowan vale" })
        #expect(!derived.contains { $0.id.hasPrefix("fav:ada@") }, "your own newsletter is not a writer you like")
        #expect(try RuntimeStore(store).ownerIdentity().isMe("ada@social.example"))
    }
}
