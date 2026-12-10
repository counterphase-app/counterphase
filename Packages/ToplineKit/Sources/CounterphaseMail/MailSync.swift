// Read-only sync. Port of tools/nc/nclib/ingest.py on IMAPSession, behind the read guard.
//
// Per account, every role folder the prototype reads (`ingest.DEFAULT_SOURCES`: inbox, archive, important, newsletters,
// junk, sent, starred, later; Gmail's All Mail with X-GM-LABELS): a first pull of N days, then incremental pulls of new
// UIDs with a flag (and label) refresh and detection of messages that left. Headers for every message, a short body
// peek for every role but sent, full bodies for inbox mail and for mail in the shown filed folders (3 December 2026,
// `FeedFolders`: what server or Apple Mail rules file into the owner's own folders shows in the feed). Folders missing on the server (one `LIST "" "*"`) are
// skipped and counted, never created. Gmail: when All Mail is read, its \Inbox label says what is in the inbox and
// INBOX itself is not read; without All Mail, INBOX is read as before. The unread set of the inbox is recorded before
// and after its sync; an unread message that became read is a fault. Nothing here logs mail content; reports and the
// sync_run table carry counts only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import ToplineCore
import ToplineSources

/// The outcome of syncing one account. Counts only.
public struct AccountSyncReport: Sendable, Hashable {
    public var account: String
    public var folders: [SyncRun]
    /// An account-level failure (no password, no connection, login refused), as fixed text.
    public var error: String?
    public var faults: [SyncRun] { folders.filter { $0.fault != nil } }
    /// Configured folders missing on the server, skipped.
    public var skipped: [String] { folders.filter(\.skipped).map(\.folder) }
    public var succeeded: Bool { error == nil && folders.allSatisfy { $0.error == nil } }
}

public enum MailSyncError: Error, Sendable, Equatable, CustomStringConvertible {
    case missingPassword
    case busy
    case incompleteUIDRemap
    public var description: String {
        switch self {
        case .missingPassword: "no app password in the Keychain"
        case .busy: "a sync of this account is already running"
        case .incompleteUIDRemap: "the server did not return all headers for the rebuilt folder"
        }
    }
}

/// Mail a running sync has just recorded in a folder the feed shows (the inbox, Gmail's All Mail, a shown filed
/// folder). Counts only. The runtime shows what has landed so far instead of waiting for every folder.
public struct MailSyncProgress: Sendable, Hashable {
    public var account: String
    public var folder: String
    /// The folder is on its first pull.
    public var firstPull: Bool
    /// New messages of this folder recorded so far in this sync, and how many it found to read.
    public var recorded: Int
    public var total: Int

    public init(account: String, folder: String, firstPull: Bool, recorded: Int, total: Int) {
        self.account = account; self.folder = folder; self.firstPull = firstPull; self.recorded = recorded; self.total = total
    }
}

/// Called from the sync, off the main actor, after each batch of headers is in the store.
public typealias MailLanded = @Sendable (MailSyncProgress) -> Void

public actor MailSync {
    public struct Options: Sendable {
        public var firstPullDays = 90
        public var headerBatch = 60
        public var flagBatch = 400
        /// Number of UIDs per FLAGS request during an inbox-only sync.
        public var lightFlagBatch = 200
        public var bodyBatch = 4
        /// Cap on a full message kept for the reader.
        /// Cap on raw message bytes fetched per mail (5 MB so inline photos and PDF attachments load in full).
        public var bodyBytes = 5_000_000
        /// Bytes of the first text part read for the snippet.
        public var snippetBytes = 6_000
        /// Bytes of the text part read for the stored plain text.
        public var textBytes = 128 * 1024
        /// Sent messages read per sync for reply-style learning, when it is on.
        public var sentStyleBatch = 25
        /// Max recent delivery/receipt messages in an archive folder (or All Mail) whose bodies are fetched per sync.
        public var archiveTrackerBodyLimit = 20
        /// Recent Sent messages whose text is read into the search index per sync (8 December 2026).
        public var sentTextBatch = 40
        /// Read the account's Drafts folder headers (read-only), so Ask and Search find drafts (8 December 2026).
        public var readDrafts = true
        public init() {}
    }

    package typealias Connector = @Sendable (MailAccount) async throws -> any MailWire

    private let store: CounterphaseStore
    private let credentials: any MailCredentials
    private let options: Options
    private let connect: Connector
    private let clock: @Sendable () -> Date
    private var running: Set<String> = []
    private var idleWaiters: [CheckedContinuation<Void, Never>] = []
    /// Cached inbox-only plan per account so light syncs skip redundant `LIST "" "*"` calls (P5).
    private var cachedInboxPlans: [String: (folders: [MailFolder], plan: Plan)] = [:]

    /// Waits until no account sync is running on this actor (used before "Delete everything", S3).
    public func waitUntilIdle() async {
        guard !running.isEmpty else { return }
        await withCheckedContinuation { idleWaiters.append($0) }
    }

    public init(store: CounterphaseStore, credentials: any MailCredentials = KeychainMailCredentials(), options: Options = Options(),
                clock: @escaping @Sendable () -> Date = Date.init) {
        self.init(store: store, credentials: credentials, options: options, clock: clock) { account in
            try await NIOTSMailWire.connect(host: account.host, port: account.port)
        }
    }

    package init(store: CounterphaseStore, credentials: any MailCredentials, options: Options = Options(),
                 clock: @escaping @Sendable () -> Date = Date.init, connector: @escaping Connector) {
        self.store = store
        self.credentials = credentials
        self.options = options
        self.clock = clock
        connect = connector
    }

    /// Reads a message whose body the inbox cache no longer has. The raw message stays in memory.
    public func readStoredMessage(id: Int64, accountID: String) async throws -> Data? {
        guard let account = try MailAccounts.load(from: store).first(where: { $0.id == accountID }),
              let location = try store.readingLocation(messageID: id, account: accountID),
              let uid = UInt32(exactly: location.uid) else { return nil }
        var session = try await Self.openSession(account, credentials: credentials, connect: connect)
        do {
            let validity = try await session.examine(location.folder)
            guard Int64(validity) == location.uidvalidity else {
                await session.close()
                return nil
            }
            let results = try await session.fetch([uid], "BODY.PEEK[]<0.\(options.bodyBytes)>")
            await session.close()
            return results.first { $0.uid == uid && !$0.literal.isEmpty }?.literal
        } catch {
            await session.close()
            throw error
        }
    }

    /// Sync every account configured in settings.
    public func syncAll() async -> [AccountSyncReport] { await syncAll(landed: nil) }

    /// The same; `landed` hears of each batch of feed mail as it is recorded.
    public func syncAll(landed: MailLanded?) async -> [AccountSyncReport] {
        await sync((try? MailAccounts.load(from: store)) ?? [], inboxOnly: false, landed: landed)
    }

    /// Live mail's light sync: only the inbox (or, on Gmail, the All Mail that stands for it) of the accounts named,
    /// every account when nil. Same session, guard and read-only proof as a full sync.
    public func syncInbox(accounts ids: Set<String>? = nil) async -> [AccountSyncReport] { await syncInbox(accounts: ids, landed: nil) }

    public func syncInbox(accounts ids: Set<String>?, landed: MailLanded?) async -> [AccountSyncReport] {
        let accounts = ((try? MailAccounts.load(from: store)) ?? []).filter { ids?.contains($0.id) ?? true }
        return await sync(accounts, inboxOnly: true, landed: landed)
    }

    /// Sync one account's inbox folders over a single read-only session.
    public func sync(_ account: MailAccount, landed: MailLanded? = nil) async -> AccountSyncReport {
        await sync(account, inboxOnly: false, landed: landed)
    }

    /// The accounts side by side, each on its own session, so a large first pull of one does not keep the others'
    /// inboxes waiting (5 December 2026). The reports keep the accounts' order.
    private func sync(_ accounts: [MailAccount], inboxOnly: Bool, landed: MailLanded?) async -> [AccountSyncReport] {
        guard accounts.count > 1 else {
            var reports: [AccountSyncReport] = []
            for account in accounts { reports.append(await sync(account, inboxOnly: inboxOnly, landed: landed)) }
            return reports
        }
        return await withTaskGroup(of: (Int, AccountSyncReport).self) { group in
            for (n, account) in accounts.enumerated() {
                group.addTask { (n, await self.sync(account, inboxOnly: inboxOnly, landed: landed)) }
            }
            var reports: [(Int, AccountSyncReport)] = []
            for await r in group { reports.append(r) }
            return reports.sorted { $0.0 < $1.0 }.map(\.1)
        }
    }

    private func sync(_ account: MailAccount, inboxOnly: Bool, landed: MailLanded?) async -> AccountSyncReport {
        var report = AccountSyncReport(account: account.id, folders: [])
        guard running.insert(account.id).inserted else {
            report.error = MailSyncError.busy.description
            return report
        }
        defer {
            running.remove(account.id)
            if running.isEmpty {
                let waiters = idleWaiters
                idleWaiters = []
                for w in waiters { w.resume() }
            }
        }
        guard !Task.isCancelled else { return report }

        let session: ReadOnlySession
        do {
            session = try await Self.openSession(account, credentials: credentials, connect: connect)
        } catch {
            report.error = Self.describe(error)
            try? store.recordSyncRun(SyncRun(ts: now, account: account.id, folder: "*", error: report.error))
            return report
        }
        var s = session
        var plan: Plan
        if inboxOnly, let cached = cachedInboxPlans[account.id], cached.folders == account.folders {
            plan = cached.plan
        } else {
            let full = await self.plan(&s, account)
            let light = full.inboxOnly
            if !light.read.isEmpty {
                cachedInboxPlans[account.id] = (account.folders, light)
            }
            plan = inboxOnly ? light : full
        }
        // In the configured order; a missing folder is a skipped run, an inbox All Mail covers is not read.
        for folder in plan.order where !plan.covered.contains(folder) {
            if Task.isCancelled { break }
            var run: SyncRun
            if plan.missing.contains(folder) {
                run = SyncRun(ts: now, account: account.id, folder: folder.name, skipped: true)
            } else {
                do {
                    run = try await syncFolder(&s, account: account, folder: folder, shown: plan.shown.contains(folder.name),
                                               inboxOnly: inboxOnly, landed: landed)
                } catch is CancellationError {
                    break
                } catch {
                    if inboxOnly { cachedInboxPlans[account.id] = nil }
                    run = SyncRun(ts: now, account: account.id, folder: folder.name, error: Self.describe(error))
                }
            }
            if Task.isCancelled { break }
            try? store.recordSyncRun(run)
            report.folders.append(run)
        }
        if !Task.isCancelled {
            // Gmail: once All Mail and its labels were read, INBOX copies recorded before are no longer followed.
            let allMail = Set(plan.read.filter { $0.role == .all }.map(\.name))
            if report.folders.contains(where: { allMail.contains($0.folder) && $0.error == nil }) {
                for folder in plan.covered { _ = try? store.retireFolder(account: account.id, folder: folder.name, now: now) }
            }
        }
        await s.close()
        return report
    }

    /// Log in with the account's password or OAuth token. An OAuth login the server refuses is retried once with a
    /// freshly refreshed token (a token revoked or expired early answers NO [AUTHENTICATIONFAILED]).
    static func openSession(_ account: MailAccount, credentials: any MailCredentials,
                            connect: Connector) async throws -> ReadOnlySession {
        guard let login = try await credentials.login(for: account), !login.isEmpty else { throw MailSyncError.missingPassword }
        do {
            return try await ReadOnlySession.open(try await connect(account), username: account.username, login: login)
        } catch let e as SourceError {
            guard case .bearer = login, case .unauthorised = e,
                  let fresh = try await credentials.refreshedLogin(for: account, rejecting: login) else { throw e }
            return try await ReadOnlySession.open(try await connect(account), username: account.username, login: fresh)
        }
    }

    struct Plan {
        /// Every folder in the configured order (special-use substitutes in place of missing names).
        var order: [MailFolder]
        /// Folders to read, in the configured order.
        var read: [MailFolder]
        /// Configured but missing on the server.
        var missing: [MailFolder]
        /// Inbox folders whose content All Mail's labels already give (Gmail).
        var covered: [MailFolder]
        /// Filed folders whose mail shows in the feed: read with full bodies and the unread proof, like the inbox.
        var shown: Set<String> = []

        /// The light sync's plan: the inbox, or All Mail where it stands for the inbox. Nothing is retired. Filed
        /// folders wait for the regular full sync (on Gmail, All Mail's labels bring them along).
        var inboxOnly: Plan {
            let roles: Set<FolderRole> = covered.isEmpty ? [.inbox] : [.all]
            let keep = { (f: MailFolder) in roles.contains(f.role) }
            return Plan(order: order.filter(keep), read: read.filter(keep), missing: missing.filter(keep), covered: [], shown: shown)
        }
    }

    /// Which configured folders exist on the server. When the listing fails, every folder is tried (a missing one then
    /// fails on its own EXAMINE, which creates nothing). The listing's RFC 6154 special-use attributes are recorded
    /// for the writer (`SpecialUse`), and a configured folder the server lacks is read under the server's own
    /// special-use mailbox for that role when no other folder of the role is there (localised Gmail:
    /// "[Google Mail]/All Mail").
    private func plan(_ s: inout ReadOnlySession, _ account: MailAccount) async -> Plan {
        let listed = try? await s.folders().filter { !$0.attributes.contains("\\noselect") && !$0.attributes.contains("\\nonexistent") }
        let special = listed.map(SpecialUse.map) ?? [:]
        if let listed {
            try? SpecialUse.save(special, account: account.id, in: store)
            if account.provider == .gmail {
                let configured = Set(account.folders.filter { $0.role == .all }.map(\.name))
                let available = special[.all] != nil || listed.contains { configured.contains($0.name) }
                GmailAllMailHealth.save(available ? .available : .unavailable, account: account.id, in: store)
            }
        }
        // Filed folders: what "All folders" finds in this listing (or the last one), and which folders show.
        let discovered = listed.map { FeedFolders.discover($0, account: account) } ?? FeedFolders.discovered(account: account.id, in: store)
        if listed != nil { try? FeedFolders.saveDiscovered(discovered, account: account.id, in: store) }
        let shownNames = Set(FeedFolders.shown(account, discovered: discovered).map(\.name))
        try? store.setFeedFolders(account: account.id, shownNames)
        let names: Set<String>? = listed.map { Set($0.map { Self.folderKey($0.name) }) }
        let wanted = FeedFolders.toRead(account, discovered: discovered)
        func onServer(_ name: String) -> Bool { names?.contains(Self.folderKey(name)) ?? true }
        var order: [MailFolder] = []
        var missing: [MailFolder] = []
        for f in wanted {
            if onServer(f.name) { order.append(f); continue }
            if let name = special[f.role], !wanted.contains(where: { $0.role == f.role && onServer($0.name) }),
               !account.folders.contains(where: { $0.name == name }), !order.contains(where: { $0.name == name }) {
                order.append(MailFolder(name, f.role, sync: true))
                continue
            }
            order.append(f)
            missing.append(f)
        }
        // Drafts (8 December 2026): headers only, read-only, so Ask and Search find a draft. Never in the feed, the
        // Brief or the counts (`inboxFilter` leaves the role out) and never written by the read sync. Gmail's drafts
        // come with All Mail's labels already. Only a Drafts folder the listing shows.
        if options.readDrafts, listed != nil, !order.contains(where: { $0.role == .drafts || $0.role == .all }) {
            let candidates = [account.folders.first { $0.role == .drafts }?.name, special[.drafts]].compactMap { $0 }
            if let name = candidates.first(where: onServer) {
                order.append(MailFolder(name, .drafts, sync: true))
            }
        }
        let present = order.filter { !missing.contains($0) }
        guard present.contains(where: { $0.role == .all }) else {
            return Plan(order: order, read: present, missing: missing, covered: [], shown: shownNames)
        }
        return Plan(order: order, read: present.filter { $0.role != .inbox }, missing: missing, covered: present.filter { $0.role == .inbox },
                    shown: shownNames)
    }

    /// INBOX is case-insensitive (RFC 3501); every other name is compared exactly.
    static func folderKey(_ name: String) -> String { name.uppercased() == "INBOX" ? "INBOX" : name }

    private var now: Timestamp { Int(clock().timeIntervalSince1970) }

    struct FolderCursor: Codable {
        var uidvalidity: Int64
        var firstPullAt: Timestamp
        var lastSync: Timestamp
    }

    static func cursorKey(_ account: MailAccount, _ folder: MailFolder) -> String { "sync:\(account.id):\(folder.name)" }

    private func syncFolder(_ s: inout ReadOnlySession, account: MailAccount, folder: MailFolder, shown: Bool = false,
                            inboxOnly: Bool = false, landed: MailLanded? = nil) async throws -> SyncRun {
        let started = now
        let since = clock().addingTimeInterval(-Double(options.firstPullDays) * 86_400)
        let validity = Int64(try await s.examine(folder.name))
        // The read-only proof is about what the feed shows: INBOX, All Mail within the window (the prototype's
        // `unseen`), and the shown filed folders. They get full bodies too.
        let isInbox = folder.role == .inbox || folder.role == .all || (shown && folder.role.isFiled)
        let labelled = folder.role == .all
        let unseen = folder.role == .all ? "UNSEEN SINCE " + ReadGuard.imapDate(since) : "UNSEEN"
        let unreadBefore = isInbox ? try await s.search(unseen) : []

        var run = SyncRun(ts: started, account: account.id, folder: folder.name)
        let cursor = try store.meta(Self.cursorKey(account, folder), as: FolderCursor.self)
        run.firstPull = cursor?.uidvalidity != validity
        let remapping = run.firstPull
            ? try store.hasOtherValidities(account: account.id, folder: folder.name, keeping: validity)
            : false
        try Task.checkCancellation()

        let present = try await s.search("SINCE " + ReadGuard.imapDate(since))
        try Task.checkCancellation()
        run.inWindow = present.count
        let known = Set(try store.knownUIDs(account: account.id, folder: folder.name, uidvalidity: validity).keys.map { UInt32($0) })

        // Known but not in the window: either aged out (still in the folder) or gone (archived, moved, deleted).
        let missing = known.subtracting(present)
        let stillThere = missing.isEmpty ? [] : try await s.search("UID " + ReadGuard.uidSet(missing))
        let gone = missing.subtracting(stillThere)
        try Task.checkCancellation()
        run.gone = try store.markGone(account: account.id, folder: folder.name, uidvalidity: validity, uids: gone.map(Int64.init),
                                      now: started)

        // Flags change when Marc reads, replies or flags elsewhere; Gmail labels when he archives or files elsewhere.
        let allKnown = known.subtracting(gone).sorted()
        let batchSize = inboxOnly ? max(1, options.lightFlagBatch) : max(1, options.flagBatch)
        for chunk in allKnown.chunked(batchSize) {
            try Task.checkCancellation()
            var flags: [Int64: [String]] = [:]
            var labels: [Int64: [String]] = [:]
            for f in try await s.fetch(chunk, labelled ? "FLAGS X-GM-LABELS" : "FLAGS") {
                guard let uid = f.uid else { continue }
                if f.flags != nil { flags[Int64(uid)] = f.flagNames }
                if labelled { labels[Int64(uid)] = f.gmailLabels ?? [] }
            }
            try Task.checkCancellation()
            run.flagUpdates += labelled
                ? try store.updateFlags(account: account.id, folder: folder.name, uidvalidity: validity, flags, labels: labels, now: started)
                : try store.updateFlags(account: account.id, folder: folder.name, uidvalidity: validity, flags, now: started)
        }

        // New messages, newest first, recorded per batch so an interrupted pull resumes where it stopped.
        let new = present.subtracting(known).sorted(by: >)
        var peekedUIDs = Set<UInt32>(new)
        for chunk in new.chunked(options.headerBatch) {
            try Task.checkCancellation()
            let messages = try await fetchHeaders(&s, Array(chunk), account: account, folder: folder, validity: validity)
            try Task.checkCancellation()
            if remapping, messages.count != chunk.count {
                let missingHeaders = Set(chunk).subtracting(messages.map { UInt32($0.location.uid) })
                if !missingHeaders.isEmpty, !(try await s.search("UID " + ReadGuard.uidSet(missingHeaders))).isEmpty {
                    throw MailSyncError.incompleteUIDRemap
                }
            }
            let recorded = try store.record(messages, now: started, replacingOldUIDs: remapping)
            run.newMessages += recorded
            // Feed mail is in the store with its headers and snippet: the screens can show it while bodies, and the
            // other folders, are still being read.
            if isInbox, recorded > 0 {
                landed?(MailSyncProgress(account: account.id, folder: folder.name, firstPull: run.firstPull,
                                         recorded: run.newMessages, total: new.count))
            }
        }

        if remapping {
            // Keep old locations through an interrupted pull. Matching rows have already taken their new UIDs.
            try Task.checkCancellation()
            run.gone += try store.retireOtherValidities(account: account.id, folder: folder.name, keeping: validity, now: started)
        }

        // Reply style (opt-in, "Learn from my Sent mail"): the text of a few of the newest sent messages, read with
        // BODY.PEEK and kept on this Mac until the runtime checks they are the owner's own.
        if folder.role == .sent, (try? store.meta(StyleStore.sentWantedKey, as: Bool.self)) == true {
            try Task.checkCancellation()
            try await stageSentTexts(&s, account: account, folder: folder, validity: validity)
        }

        // Sent text for search (8 December 2026): the first text part of recent Sent mail goes into the search index
        // only, so Ask and Search find what the owner wrote. Best effort; a read-guard refusal still stops the sync.
        if folder.role == .sent, options.sentTextBatch > 0 {
            try Task.checkCancellation()
            try await indexSentTexts(&s, account: account, folder: folder, validity: validity, now: started)
        }

        if isInbox {
            try Task.checkCancellation()
            let (got, errors, bodyUIDs) = try await fetchBodies(&s, account: account, folder: folder, validity: validity, now: started)
            peekedUIDs.formUnion(bodyUIDs)
            run.bodies = got
            if errors == 0, !Task.isCancelled {
                try store.pruneBodies(now: started)
                try store.pruneSentText(now: started)
            }

            // Read-only proof: nothing unread before that this sync PEEKed may be read after, unless it left the folder meanwhile.
            // Messages this sync did not PEEK (e.g. read by the user on another device or in Counterphase mid-sync) are not a fault.
            let unreadAfter = try await s.search(unseen)
            let candidates = unreadBefore.subtracting(unreadAfter).intersection(peekedUIDs)
            let lost = candidates.isEmpty ? [] : try await s.search("UID " + ReadGuard.uidSet(candidates))
            run.unreadBefore = unreadBefore.count
            run.unreadAfter = unreadAfter.count
            run.unreadLost = lost.count
            if !lost.isEmpty { run.fault = "unread set changed: \(lost.count) unread message(s) became read during sync" }
        } else if folder.role == .archive, options.archiveTrackerBodyLimit > 0 {
            try Task.checkCancellation()
            let candidates = try store.trackerBodyCandidates(account: account.id, folder: folder.name, uidvalidity: validity,
                                                             now: started, limit: options.archiveTrackerBodyLimit)
            if !candidates.isEmpty {
                let todo = Dictionary(candidates.map { (UInt32($0.uid), $0.msgID) }, uniquingKeysWith: { a, _ in a })
                let (got, _) = try await fetchBodyUIDs(&s, todo: todo, account: account)
                run.bodies = got
            }
        }

        try Task.checkCancellation()
        try store.setMeta(Self.cursorKey(account, folder), FolderCursor(
            uidvalidity: validity, firstPullAt: run.firstPull ? started : (cursor?.firstPullAt ?? started), lastSync: started))
        return run
    }

    private func fetchHeaders(_ s: inout ReadOnlySession, _ uids: [UInt32], account: MailAccount, folder: MailFolder,
                              validity: Int64) async throws -> [FetchedMessage] {
        let labelled = folder.role == .all
        let items = (labelled ? "FLAGS X-GM-LABELS" : "FLAGS")
            + " INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (\(HeaderFields.names))]"
        let fetched = try await s.fetch(uids, items)
        let stamp = now
        var messages: [UInt32: FetchedMessage] = [:]
        var bySection: [IMAPTextSection: [UInt32]] = [:]
        for f in fetched {
            guard let uid = f.uid else { continue }
            var header = HeaderFields.parse(f.literal, account: account.id, fallbackTS: stamp)
            if let received = f.receivedAt { header.ts = Int(received.timeIntervalSince1970) }
            header.size = f.size
            messages[uid] = FetchedMessage(header: header, location: LocationKey(account: account.id, folder: folder.name,
                                                                                 uidvalidity: validity, uid: Int64(uid)),
                                           role: folder.role, flags: f.flagNames, labels: labelled ? (f.gmailLabels ?? []) : [])
            let parts = f.textSections.parts
            if let part = parts.first(where: { !$0.isHTML }) ?? parts.first {
                bySection[part, default: []].append(uid)
            }
        }
        for (part, group) in bySection.sorted(by: { $0.key.section < $1.key.section }) {
            for f in try await s.fetch(group.sorted(), "BODY.PEEK[\(part.section)]<0.\(options.snippetBytes)>") {
                guard let uid = f.uid, !f.literal.isEmpty else { continue }
                let text = MailText.plainBody(part.decode(f.literal), isHTML: part.isHTML)
                messages[uid]?.header.snippet = HeaderFields.snippet(text)
                messages[uid]?.header.replyLine = HeaderFields.replyLine(text)
            }
        }
        return messages.keys.sorted(by: >).compactMap { messages[$0] }
    }

    /// Full bodies for messages in this inbox folder that have none yet (and recent delivery/receipt messages in All
    /// Mail, bounded by `archiveTrackerBodyLimit`), with BODY.PEEK so nothing is marked read.
    private func fetchBodies(_ s: inout ReadOnlySession, account: MailAccount, folder: MailFolder,
                             validity: Int64, now started: Timestamp) async throws -> (got: Int, errors: Int, uids: Set<UInt32>) {
        let have = try store.bodyIDs()
        var todo: [UInt32: Int64] = [:]
        for loc in try store.inboxLocations().values
        where loc.location.account == account.id && loc.location.folder == folder.name && loc.location.uidvalidity == validity
            && !have.contains(loc.msgID) {
            todo[UInt32(loc.location.uid)] = loc.msgID
        }
        if folder.role == .all, options.archiveTrackerBodyLimit > 0 {
            let candidates = try store.trackerBodyCandidates(account: account.id, folder: folder.name, uidvalidity: validity,
                                                             now: started, limit: options.archiveTrackerBodyLimit)
            for c in candidates where todo[UInt32(c.uid)] == nil {
                todo[UInt32(c.uid)] = c.msgID
            }
        }
        let (got, errors) = try await fetchBodyUIDs(&s, todo: todo, account: account)
        return (got, errors, Set(todo.keys))
    }

    /// Fetches full bodies for `todo` (UID → msgID) in batches using BODY.PEEK.
    private func fetchBodyUIDs(_ s: inout ReadOnlySession, todo: [UInt32: Int64],
                               account: MailAccount) async throws -> (got: Int, errors: Int) {
        var got = 0
        var errors = 0
        for chunk in todo.keys.sorted(by: >).chunked(options.bodyBatch) {
            do {
                let structures = Dictionary(try await s.fetch(chunk, "BODYSTRUCTURE").compactMap { f in f.uid.map { ($0, f.textSections) } },
                                            uniquingKeysWith: { a, _ in a })
                let raws = Dictionary(try await s.fetch(chunk, "BODY.PEEK[]<0.\(options.bodyBytes)>").compactMap { f in
                    f.uid.map { ($0, f.literal) }
                }, uniquingKeysWith: { a, _ in a })
                var texts: [UInt32: String] = [:]
                var bySection: [IMAPTextSection: [UInt32]] = [:]
                for (uid, found) in structures {
                    if let part = found.parts.first(where: { !$0.isHTML }) ?? found.parts.first { bySection[part, default: []].append(uid) }
                }
                for (part, group) in bySection.sorted(by: { $0.key.section < $1.key.section }) {
                    for f in try await s.fetch(group.sorted(), "BODY.PEEK[\(part.section)]<0.\(options.textBytes)>") {
                        guard let uid = f.uid else { continue }
                        texts[uid] = MailText.plainBody(part.decode(f.literal), isHTML: part.isHTML)
                    }
                }
                let stamp = now
                for uid in chunk {
                    try Task.checkCancellation()
                    guard let msgID = todo[uid], let raw = raws[uid], !raw.isEmpty else { continue }
                    // Kind, rich and attachment names come from the same MIME reading the reader uses (MessageRender).
                    let facts = MessageRender.facts(raw: raw)
                    try store.saveBody(StoredBody(msgID: msgID, raw: raw, text: texts[uid] ?? "",
                                                  kind: facts.kind, rich: facts.rich, attachments: facts.attachments,
                                                  truncated: raw.count >= options.bodyBytes, fetched: stamp, account: account.id))
                    got += 1
                }
            } catch let refusal as ReadGuard.Refusal {
                throw refusal
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                errors += 1
            }
        }
        return (got, errors)
    }

    /// Up to `sentStyleBatch` sent messages per sync, newest first, until `StyleStore.sentCap` are kept. A failed
    /// fetch is skipped (learning is best effort); a read-guard refusal still stops the sync.
    private func stageSentTexts(_ s: inout ReadOnlySession, account: MailAccount, folder: MailFolder, validity: Int64) async throws {
        let styles = StyleStore(store.db)
        guard let todo = try? styles.sentCandidates(account: account.id, folder: folder.name, uidvalidity: validity,
                                                    limit: options.sentStyleBatch), !todo.isEmpty else { return }
        let byUID = Dictionary(todo.map { (UInt32($0.uid), $0) }, uniquingKeysWith: { a, _ in a })
        do {
            let texts = try await fetchTexts(&s, Array(byUID.keys).sorted())
            let stamp = now
            for (uid, c) in byUID {
                try styles.stage(mid: c.mid, account: account.id, text: texts[uid] ?? "", ts: c.ts, now: stamp)
            }
        } catch let refusal as ReadGuard.Refusal {
            throw refusal
        } catch {
            return
        }
    }

    /// Up to `sentTextBatch` recent Sent messages with no stored text, newest first, into the search index.
    private func indexSentTexts(_ s: inout ReadOnlySession, account: MailAccount, folder: MailFolder, validity: Int64,
                                now started: Timestamp) async throws {
        guard let todo = try? store.sentTextCandidates(account: account.id, folder: folder.name, uidvalidity: validity,
                                                       now: started, limit: options.sentTextBatch), !todo.isEmpty else { return }
        let byUID = Dictionary(todo.map { (UInt32($0.uid), $0.msgID) }, uniquingKeysWith: { a, _ in a })
        do {
            let texts = try await fetchTexts(&s, Array(byUID.keys).sorted())
            var out: [Int64: String] = [:]
            for (uid, id) in byUID { out[id] = texts[uid] ?? "" }
            try store.indexSentText(out, now: started)
        } catch let refusal as ReadGuard.Refusal {
            throw refusal
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return
        }
    }

    /// The first plain (else HTML) text part of each message, as plain text, read with BODY.PEEK.
    private func fetchTexts(_ s: inout ReadOnlySession, _ uids: [UInt32]) async throws -> [UInt32: String] {
        var texts: [UInt32: String] = [:]
        for chunk in uids.chunked(options.headerBatch) {
            var bySection: [IMAPTextSection: [UInt32]] = [:]
            for f in try await s.fetch(chunk, "BODYSTRUCTURE") {
                guard let uid = f.uid else { continue }
                if let part = f.textSections.parts.first(where: { !$0.isHTML }) ?? f.textSections.parts.first { bySection[part, default: []].append(uid) }
            }
            for (part, group) in bySection.sorted(by: { $0.key.section < $1.key.section }) {
                for f in try await s.fetch(group.sorted(), "BODY.PEEK[\(part.section)]<0.\(options.snippetBytes)>") {
                    guard let uid = f.uid else { continue }
                    texts[uid] = MailText.plainBody(part.decode(f.literal), isHTML: part.isHTML)
                }
            }
        }
        return texts
    }

    /// Fixed, content-free text for an error. ToplineSources errors never carry server text or message data.
    static func describe(_ error: any Error) -> String {
        switch error {
        case let refusal as ReadGuard.Refusal: refusal.description
        case let e as MailSyncError: e.description
        default: String(String(describing: error).prefix(160))
        }
    }
}

extension Array {
    func chunked(_ size: Int) -> [ArraySlice<Element>] {
        stride(from: 0, to: count, by: Swift.max(1, size)).map { self[$0..<Swift.min($0 + size, count)] }
    }
}

extension ReadOnlySession {
    mutating func fetch(_ uids: ArraySlice<UInt32>, _ items: String) async throws -> [IMAPSession.Fetch] {
        try await fetch(Array(uids), items)
    }
}

/// RFC 6154 special-use mailboxes per account, as the last listing reported them: role → server name. The writer
/// resolves Archive, Drafts and All Mail here; a folder the owner picked in Settings still wins (`MailboxWriter`).
public enum SpecialUse {
    static let attributes: [(String, FolderRole)] = [
        ("\\all", .all), ("\\archive", .archive), ("\\drafts", .drafts), ("\\sent", .sent), ("\\junk", .junk),
        ("\\trash", .trash), ("\\flagged", .starred),
    ]

    static func key(_ account: String) -> String { "mail.specialUse." + account }

    static func map(_ listed: [(name: String, attributes: Set<String>)]) -> [FolderRole: String] {
        var out: [FolderRole: String] = [:]
        for (attribute, role) in attributes {
            if let hit = listed.first(where: { $0.attributes.contains(attribute) }) { out[role] = hit.name }
        }
        return out
    }

    public static func load(account: String, from store: CounterphaseStore) -> [FolderRole: String] {
        let raw = (try? store.setting(key(account), as: [String: String].self)) ?? nil
        var out: [FolderRole: String] = [:]
        for (k, v) in raw ?? [:] { if let role = FolderRole(rawValue: k) { out[role] = v } }
        return out
    }

    static func save(_ map: [FolderRole: String], account: String, in store: CounterphaseStore) throws {
        let raw = Dictionary(uniqueKeysWithValues: map.map { ($0.key.rawValue, $0.value) })
        if (try? store.setting(key(account), as: [String: String].self)) ?? nil == raw { return }
        try store.setSetting(key(account), json: raw)
    }
}

/// Last confirmed Gmail folder discovery. A failed LIST leaves the previous observation in place.
public enum GmailAllMailHealth: String, Codable, Sendable {
    case available, unavailable

    private static func key(_ account: String) -> String { "mail.gmailAllMail." + account }

    public static func load(account: String, from store: CounterphaseStore) -> Self? {
        try? store.setting(key(account), as: Self.self)
    }

    static func save(_ health: Self, account: String, in store: CounterphaseStore) {
        if load(account: account, from: store) != health {
            try? store.setSetting(key(account), json: health)
        }
    }
}
