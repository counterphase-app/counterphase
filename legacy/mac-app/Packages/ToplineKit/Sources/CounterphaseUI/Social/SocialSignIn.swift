// "Sign in or type your handle" (2 December 2026): the one model onboarding's Feeds card and Settings → Feeds share
// for importing who you follow. Mastodon signs in through the browser sheet (`MastodonSignIn`), or reads the public
// list when the reader only wants that. Bluesky follows are public, so a handle is enough: Bluesky's public AppView
// answers `getFollows` without an account.
//
// AT Protocol OAuth is deliberately not built. It needs a client-metadata JSON hosted at a public https address
// (the client id is that URL), DPoP-bound tokens and a PAR request per sign-in, which buys nothing for public
// follows. Replying (9 December 2026) signs in with an app password instead (`BlueskySignIn`): the handle's follows
// are still read publicly, and the session's tokens stay in the Keychain.
//
// Each lookup returns a `SourceImport` for the host to show in its picker; nothing is followed here. Pressing
// "Sign in" or "Look up" is the consent (3 December 2026, Marc): no box to tick. The server's own sign-in page shows
// what is shared, and the disclosure text lives on in the buttons' hover help.

import Foundation
import Observation
import CounterphaseStore

/// What the shared sign-in needs from the app.
public struct SocialSignInEnvironment: Sendable {
    public var http: any ConnectionHTTP
    public var secrets: any SecretWriting
    public var store: CounterphaseStore
    /// The system's browser sheet; nil where it cannot open (tests that do not sign in, previews).
    public var webAuth: MastodonWebAuth?
    public var now: @Sendable () -> Date

    public init(http: any ConnectionHTTP, secrets: any SecretWriting, store: CounterphaseStore, webAuth: MastodonWebAuth?,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.http = http; self.secrets = secrets; self.store = store; self.webAuth = webAuth; self.now = now
    }
}

@MainActor @Observable
public final class SocialSignIn {
    public enum Phase: Sendable, Equatable {
        case idle
        /// Working, with what is happening in a few words.
        case working(String)
        case failed(String)

        public var isWorking: Bool { if case .working = self { true } else { false } }
        public var problem: String? { if case .failed(let why) = self { why } else { nil } }
    }

    public var mastodonDraft = "" { didSet { if mastodonDraft != oldValue { if !mastodon.isWorking { mastodon = .idle } } } }
    public internal(set) var mastodon: Phase = .idle
    /// Who is signed in to Mastodon, kept in the store (no secret in it).
    public internal(set) var connection: MastodonConnection?

    public var blueskyDraft = "" { didSet { if blueskyDraft != oldValue { if !bluesky.isWorking { bluesky = .idle } } } }
    /// An app password, typed for one sign-in and cleared after it: never stored.
    public var blueskyPasswordDraft = ""
    public internal(set) var bluesky: Phase = .idle
    /// Who is signed in to Bluesky (for replying), kept in the store (no secret in it).
    public internal(set) var blueskyConnection: BlueskyConnection?

    @ObservationIgnored let env: SocialSignInEnvironment
    /// Told each handle that is the owner's: the signed-in account, or a handle whose follows were read
    /// ("@ada@social.example", "@ada.bsky.social"). Settings adds it to the saved profile; onboarding to its draft.
    @ObservationIgnored public var learntHandle: @MainActor (String) -> Void = { _ in }
    @ObservationIgnored var task: Task<Void, Never>?

    public init(_ env: SocialSignInEnvironment) {
        self.env = env
        reload()
    }

    var signIn: MastodonSignIn {
        MastodonSignIn(http: env.http, keychain: MastodonKeychain(secrets: env.secrets), webAuth: env.webAuth, now: env.now)
    }

    var blueskySignIn: BlueskySignIn {
        BlueskySignIn(http: env.http, keychain: BlueskyKeychain(secrets: env.secrets), now: env.now)
    }

    /// Reads the signed-in accounts again (another window may have signed in or out).
    public func reload() {
        connection = MastodonConnection.load(from: env.store)
        blueskyConnection = BlueskyConnection.load(from: env.store)
    }

    // MARK: Mastodon

    public var mastodonAccount: MastodonAddress.Account? { MastodonAddress.parse(mastodonDraft) }

    /// What the ticked box agrees to, for the typed server; nil until an address is typed.
    public var mastodonDisclosure: String? {
        guard let a = mastodonAccount else { return nil }
        return "Counterphase contacts \(a.instance): it registers itself there, opens the sign-in page, then reads your account and who you follow. Only your account name and the sign-in are sent."
    }

    public var canSignIn: Bool { mastodonAccount != nil && !mastodon.isWorking }
    public var signInAvailable: Bool { env.webAuth != nil }

    public var mastodonHint: String? {
        let d = mastodonDraft.trimmingCharacters(in: .whitespaces)
        guard !d.isEmpty, mastodonAccount == nil else { return nil }
        return "Use your full address, such as @name@social.example.org."
    }

    /// Signs in through the browser sheet, keeps the token in the Keychain, and reads who the account follows.
    public func signInMastodon(existing: [FeedSource]) async -> SourceImport? {
        guard let account = mastodonAccount else { mastodon = .failed("Use your full address, such as @name@social.example.org."); return nil }
        mastodon = .working("Waiting for \(account.instance)…")
        do {
            if connection != nil { await signOutMastodon(); mastodon = .working("Waiting for \(account.instance)…") }   // one at a time
            let c = try await signIn.signIn(account)
            connection = c
            try? MastodonConnection.save(c, to: env.store)
            learntHandle(c.handle)
            mastodonDraft = ""
            return await readMastodon(existing: existing)
        } catch is CancellationError {
            mastodon = .idle
        } catch let e as MastodonSignInError {
            mastodon = .failed(e.description)
        } catch let e as SourceImportError {
            mastodon = .failed(e.description)
        } catch {
            mastodon = .failed("Could not reach \(account.instance). Check the address and that you are online.")
        }
        return nil
    }

    /// Who the signed-in account follows, read with its token.
    public func readMastodon(existing: [FeedSource]? = nil) async -> SourceImport? {
        guard let c = connection else { return nil }
        mastodon = .working("Reading who \(c.handle) follows…")
        do {
            let (fresh, list) = try await signIn.following(c)
            var kept = fresh
            if let now = MastodonConnection.load(from: env.store), now.handle == fresh.handle { kept.imported = now.imported }
            connection = kept
            try? MastodonConnection.save(kept, to: env.store)
            mastodon = .idle
            if list.isEmpty { mastodon = .failed("\(c.handle) follows nobody yet."); return nil }
            var i = SourceImport.following(list, existing: existing ?? currentFeeds(), section: .mastodon, heading: "Who \(c.handle) follows")
            i.account = c.handle
            i.source = c.handle
            return i
        } catch SourceImportError.signedOut(let handle) {
            // Revoked on the server: forget it here too, so the card offers to sign in again.
            await signOutMastodon()
            mastodon = .failed(SourceImportError.signedOut(handle).description)
        } catch let e as SourceImportError {
            mastodon = .failed(e.description)
        } catch {
            mastodon = .failed("Could not reach \(c.instance). Try again in a moment.")
        }
        return nil
    }

    /// The public list only, without signing in (the old path). A hidden list asks to sign in instead.
    public func publicMastodon(existing: [FeedSource]? = nil) async -> SourceImport? {
        guard let account = mastodonAccount else { mastodon = .failed("Type your address first, such as @name@social.example.org."); return nil }
        mastodon = .working("Reading who \(account.handle) follows…")
        do {
            let list = try await MastodonFollowing.fetch(account, http: env.http)
            mastodon = .idle
            if list.isEmpty { mastodon = .failed("\(account.handle) follows nobody yet."); return nil }
            learntHandle(account.handle)
            var i = SourceImport.following(list, existing: existing ?? currentFeeds(), section: .mastodon, heading: "Who \(account.handle) follows")
            i.source = account.handle
            return i
        } catch SourceImportError.privateList(let a) {
            mastodon = .failed("\(a) keeps who they follow private. Sign in to read it, or use a file.")
        } catch let e as SourceImportError {
            mastodon = .failed(e.description)
        } catch {
            mastodon = .failed("Could not reach \(account.instance). Check the address and that you are online.")
        }
        return nil
    }

    /// "Allow replying": signs in again asking to find posts and write statuses. Nothing is posted until the reader
    /// presses Send on a reply.
    public func allowMastodonReplies() async {
        guard let c = connection else { return }
        mastodon = .working("Waiting for \(c.instance)…")
        do {
            let fresh = try await signIn.allowReplying(c)
            connection = fresh
            try? MastodonConnection.save(fresh, to: env.store)
            mastodon = .idle
        } catch is CancellationError {
            mastodon = .idle
        } catch let e as MastodonSignInError {
            mastodon = .failed(e.description)
        } catch let e as SourceImportError {
            mastodon = .failed(e.description)
        } catch {
            mastodon = .failed("Could not reach \(c.instance). Try again in a moment.")
        }
    }

    /// Revokes the token on the server when it can, deletes it from the Keychain and forgets the account.
    public func signOutMastodon() async {
        guard let c = connection else { return }
        mastodon = .working("Signing out…")
        await signIn.signOut(c)
        connection = nil
        try? MastodonConnection.save(nil, to: env.store)
        mastodon = .idle
    }

    // MARK: Bluesky

    public var blueskyActor: String? { BlueskyAddress.parse(blueskyDraft) }

    public var blueskyDisclosure: String? {
        guard let actor = blueskyActor else { return nil }
        return "Counterphase asks Bluesky's public API (\(BlueskyAddress.apiHost)) for the accounts @\(actor) follows. No sign-in; only the handle is sent."
    }

    public var canLookUpBluesky: Bool { blueskyActor != nil && !bluesky.isWorking }

    public var blueskyHint: String? {
        let d = blueskyDraft.trimmingCharacters(in: .whitespaces)
        guard !d.isEmpty, blueskyActor == nil else { return nil }
        return "Use a handle such as @name.bsky.social, or your own domain."
    }

    public func lookUpBluesky(existing: [FeedSource]? = nil) async -> SourceImport? {
        guard let actor = blueskyActor else { bluesky = .failed("Use a handle such as @name.bsky.social."); return nil }
        bluesky = .working("Reading who @\(actor) follows…")
        do {
            let list = try await BlueskyFollowing.fetch(actor, http: env.http)
            bluesky = .idle
            if list.isEmpty { bluesky = .failed("@\(actor) follows nobody yet."); return nil }
            if !actor.hasPrefix("did:") { learntHandle("@" + actor) }
            var i = SourceImport.following(list, existing: existing ?? currentFeeds(), section: .bluesky, heading: "Who @\(actor) follows")
            i.source = "@" + actor
            return i
        } catch let e as SourceImportError {
            bluesky = .failed(e.description)
        } catch {
            bluesky = .failed("Could not reach Bluesky. Try again in a moment.")
        }
        return nil
    }

    public var canSignInBluesky: Bool { blueskyActor != nil && !blueskyPasswordDraft.isEmpty && !bluesky.isWorking }

    /// Signs in with the handle and an app password (cleared at once), then reads who the account follows.
    public func signInBluesky(existing: [FeedSource]? = nil) async -> SourceImport? {
        guard let actor = blueskyActor, !actor.hasPrefix("did:") else { bluesky = .failed("Use a handle such as @name.bsky.social."); return nil }
        let password = blueskyPasswordDraft
        blueskyPasswordDraft = ""
        bluesky = .working("Signing in to Bluesky…")
        do {
            if blueskyConnection != nil { await signOutBluesky() }
            let c = try await blueskySignIn.signIn(handle: actor, appPassword: password)
            blueskyConnection = c
            try? BlueskyConnection.save(c, to: env.store)
            learntHandle(c.at)
            blueskyDraft = ""
            return await readBluesky(existing: existing)
        } catch let e as BlueskySignInError {
            bluesky = .failed(e.description)
        } catch let e as SourceImportError {
            bluesky = .failed(e.description)
        } catch {
            bluesky = .failed("Could not reach Bluesky. Try again in a moment.")
        }
        return nil
    }

    /// Who the signed-in Bluesky account follows (a public list, read by its DID).
    public func readBluesky(existing: [FeedSource]? = nil) async -> SourceImport? {
        guard let c = blueskyConnection else { return nil }
        bluesky = .working("Reading who \(c.at) follows…")
        do {
            let list = try await BlueskyFollowing.fetch(c.did, http: env.http)
            bluesky = .idle
            if list.isEmpty { bluesky = .failed("\(c.at) follows nobody yet."); return nil }
            var i = SourceImport.following(list, existing: existing ?? currentFeeds(), section: .bluesky, heading: "Who \(c.at) follows")
            i.account = c.at
            i.source = c.at
            return i
        } catch let e as SourceImportError {
            bluesky = .failed(e.description)
        } catch {
            bluesky = .failed("Could not reach Bluesky. Try again in a moment.")
        }
        return nil
    }

    public func signOutBluesky() async {
        guard let c = blueskyConnection else { return }
        bluesky = .working("Signing out…")
        await blueskySignIn.signOut(c)
        blueskyConnection = nil
        try? BlueskyConnection.save(nil, to: env.store)
        bluesky = .idle
    }

    // MARK: After an import

    /// Counts `n` follows added through the signed-in account (Mastodon or Bluesky, by handle).
    public func recordImported(_ n: Int, account: String?) {
        guard let account else { return }
        MastodonConnection.recordImported(n, account: account, in: env.store)
        BlueskyConnection.recordImported(n, account: account, in: env.store)
        reload()
    }

    func currentFeeds() -> [FeedSource] { (try? FeedStore(env.store.db).feeds()) ?? [] }
}
