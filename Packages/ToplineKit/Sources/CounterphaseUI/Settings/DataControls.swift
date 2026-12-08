// Settings → Privacy and data: what leaves the Mac on each route, the content-free write log, export and wipe.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import CounterphaseAgentKit
import ToplineSecrets

// MARK: - What leaves the Mac

public struct PrivacyLine: Sendable, Hashable, Identifiable {
    public enum Kind: String, Sendable, Hashable { case stays, leaves, provider }
    public var title: String
    public var detail: String
    /// `stays`: nothing leaves; `provider`: your own mail provider; `leaves`: items go to a third party you accepted.
    public var kind: Kind
    public var id: String { title }
}

public enum PrivacyReport {
    public static func lines(accounts: [MailAccount], classifier: ClassifierSetting, summaries: ModelRouteSetting?,
                             brief: BriefPreferences, glinerInstalled: Bool, travel: TravelSettings? = nil,
                             fallback: ModelFallbackSetting? = nil) -> [PrivacyLine] {
        var out: [PrivacyLine] = []
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_GB")
        date.dateStyle = .medium
        func accepted(_ c: CloudConsent?) -> String { c.map { " You accepted this on \(date.string(from: $0.acceptedAt))." } ?? "" }

        if accounts.isEmpty {
            out.append(PrivacyLine(title: "Mail", detail: "No account yet.", kind: .stays))
        }
        for a in accounts {
            out.append(PrivacyLine(title: "Mail · \(a.username)",
                                   detail: "Read from \(a.host) with your app password or sign-in. Changes, and the messages you write, go only on your click, through this account.",
                                   kind: .provider))
        }
        if !accounts.isEmpty { out.append(storedMailLine) }
        if accounts.contains(where: { $0.usage != .me && !$0.agents.isEmpty }) { out.append(agentMailLine) }

        let p = classifier.primary
        if let provider = p.hosted {
            out.append(PrivacyLine(title: "Sorting model · \(p.title)",
                                   detail: "Items are sent to \(provider.displayName) (\(p.host ?? "")): sender, subject and the start of the text.\(accepted(classifier.consent(for: p)))",
                                   kind: .leaves))
        } else {
            out.append(PrivacyLine(title: "Sorting model · \(p.title)", detail: "Runs on this Mac. Nothing leaves it.", kind: .stays))
        }
        if let s = classifier.shadow, s != p {
            if let provider = s.hosted {
                out.append(PrivacyLine(title: "Comparison · \(s.title)",
                                       detail: "Items are sent to \(provider.displayName) (\(s.host ?? "")) for the comparison only.\(accepted(classifier.consent(for: s)))",
                                       kind: .leaves))
            } else {
                out.append(PrivacyLine(title: "Comparison · \(s.title)", detail: "Runs on this Mac. Nothing leaves it.", kind: .stays))
            }
        }

        if let r = summaries?.route {
            if r.isLocal {
                out.append(PrivacyLine(title: "Assistant model · \(r.onDeviceTitle ?? r.model)",
                                       detail: "Runs on this Mac (\(r.isOnDevice ? "inside Counterphase and macOS" : r.host ?? "loopback")). Nothing leaves it.",
                                       kind: .stays))
            } else {
                out.append(PrivacyLine(title: "Assistant model · \(r.providerName)",
                                       detail: "Items are sent to \(r.providerName) (\(r.host ?? "")): mail that matters or that you open, replies you ask it to draft, your favourites' new mail and feed items for the Brief's From your favourites (one person per request), and, when you use Ask about an item, your questions with that item's text (for mail, the earlier messages of its conversation too), sign-in codes removed.\(accepted(summaries?.consent))",
                                       kind: .leaves))
                // Backups (docs/proposals/2026-12-07-backup-models.md): only with a cloud assistant model, and a hosted
                // backup only with its consent, as the chain builds them.
                if let b = fallback?.consentedBackup {
                    out.append(PrivacyLine(title: "Backup assistant · \(b.providerName)",
                                           detail: "Only when the assistant model is out of usage or not answering: the same items go to \(b.providerName) (\(b.host ?? "")) instead.\(accepted(fallback?.backupConsent))",
                                           kind: .leaves))
                }
                if let l = fallback?.local {
                    out.append(PrivacyLine(title: "Backup on this Mac · \(l.title)",
                                           detail: "When the cloud models are not answering, the assistant runs on this Mac. Nothing leaves it.",
                                           kind: .stays))
                }
            }
        } else {
            out.append(PrivacyLine(title: "Assistant model", detail: "Off. No summaries or drafts are written.", kind: .stays))
        }

        if brief.weatherWanted {
            out.append(PrivacyLine(title: "Weather", detail: "The place name \"\(brief.weatherPlace)\" goes to Open-Meteo, about once an hour.", kind: .leaves))
        } else {
            out.append(PrivacyLine(title: "Weather", detail: "Off.", kind: .stays))
        }
        out += BriefChipPrivacy.lines(brief, date: date)
        let trips = travel ?? TravelSettings.resolve(brief)
        out.append(PrivacyLine(title: "Travel times", detail: trips.privacyDetail, kind: trips.enabled ? .leaves : .stays))
        if p == .gliner || classifier.shadow == .gliner {
            out.append(PrivacyLine(title: "Sorting model download",
                                   detail: glinerInstalled ? "Downloaded once from huggingface.co and checked; nothing is sent back."
                                       : "Not downloaded yet. When you download it, only the file request goes to huggingface.co.",
                                   kind: .stays))
        }
        out.append(PrivacyLine(title: "Reminders and Calendar", detail: "Read on this Mac through macOS. Nothing leaves it.", kind: .stays))
        out.append(teachingLine)
        return out
    }

    /// The working copy of mail: received and Sent messages and how they thread, in the local database.
    public static let storedMailLine = PrivacyLine(
        title: "Mail kept on this Mac",
        detail: "Messages, your Sent mail and how they thread into conversations are kept in Counterphase's database on this Mac. The text of Sent mail is kept for \(CounterphaseStore.sentBodyRetentionDays) days. Attachments and pictures you add are resized here before they are sent.",
        kind: .stays)

    /// Accounts shared with an agent (Folders & use): whose mail it is, decided here (7 December 2026).
    public static let agentMailLine = PrivacyLine(
        title: "Agents' mail",
        detail: "On accounts you share with an agent, Counterphase reads only message headers and folders to tell the agent's mail from yours, on this Mac. The agent's mail is kept out of AI prompts: Ask, summaries in the background and hosted sorting.",
        kind: .stays)

    /// Hand to agent, when turned on. Per item, on your click.
    public static let handoverLine = PrivacyLine(
        title: "Hand to agent",
        detail: "Off unless you turn it on. Only when you hand an item over, to the agent you pick: its details, summary, your note and its text, with one-time sign-in codes redacted and fenced as untrusted data in propose-only mode by default. For mail that is the whole message and the earlier messages of its conversation, yours included, unless you leave them out under What goes. Each agent gets as much as it can take; what does not fit is left out, oldest messages first. The first send to a new agent address shows the whole packet first. A copy for a coding agent is saved in your Hand-overs folder; for ChatGPT the request and the item are copied for you to paste. An agent that uses a cloud model passes what it reads to that provider.",
        kind: .leaves)

    /// Hand to agent while off (the default on new installs).
    /// "Show the post here" on a Favourite people on X or topic post (7 December 2026).
    public static let xEmbedLine = "Only when you click Show the post here on an X post: that post's address goes to X's embed service (publish.twitter.com), which returns its exact text. X sees which post you open, as it would on x.com. No X script, cookies or pictures are loaded and nothing is kept."

    public static let handoverOffLine = PrivacyLine(
        title: "Hand to agent",
        detail: "Off unless you turn it on in Settings → Agents. No items are passed to external agents.",
        kind: .stays)

    /// Mac Contacts in the To, Cc and Bcc fields, once you allowed it.
    public static let contactsLine = PrivacyLine(
        title: "Contacts",
        detail: "Read on this Mac to suggest recipients as you type, because you allowed it. Nothing leaves it.",
        kind: .stays)

    /// What you taught: category corrections, More, Less and Never.
    public static let teachingLine = PrivacyLine(
        title: "What you taught",
        detail: "Category corrections, More, Less and Never are kept in the database on this Mac. Nothing leaves it.",
        kind: .stays)

    public struct Group: Identifiable, Sendable, Equatable {
        public var kind: PrivacyLine.Kind
        public var title: String
        public var subtitle: String
        public var lines: [PrivacyLine]
        public var id: PrivacyLine.Kind { kind }
    }

    /// Splits the report into three clear groups so local models never sit under "Leaves this Mac".
    public static func grouped(_ lines: [PrivacyLine]) -> [Group] {
        let leaves = lines.filter { $0.kind == .leaves }
        let provider = lines.filter { $0.kind == .provider }
        let stays = lines.filter { $0.kind == .stays }
        var out: [Group] = [
            Group(kind: .leaves, title: "Leaves this Mac",
                  subtitle: "Sent to a third-party service you accepted.", lines: leaves),
        ]
        if !provider.isEmpty {
            out.append(Group(kind: .provider, title: "Your own accounts and feeds",
                             subtitle: "Direct connections to your mail providers and feeds.", lines: provider))
        }
        if !stays.isEmpty {
            out.append(Group(kind: .stays, title: "Stays on this Mac",
                             subtitle: "Runs locally or turned off. Nothing is sent.", lines: stays))
        }
        return out
    }
}

/// Settings → Privacy and data: each side-panel site you allowed (the top bar until 4 December 2026), and how flights are handled.
enum BriefChipPrivacy {
    static func name(_ host: String) -> String {
        switch host {
        case BriefChipHosts.currency: "Frankfurter"
        case BriefChipHosts.crypto: "CoinGecko"
        case BriefChipHosts.stock: "Yahoo Finance (unofficial source)"
        case BriefChipHosts.flight: "adsb.lol"
        case BriefChipHosts.flightKeyed: "AeroDataBox"
        default: host
        }
    }

    static func lines(_ brief: BriefPreferences, date: DateFormatter) -> [PrivacyLine] {
        var out: [PrivacyLine] = []
        for (host, at) in brief.chipConsents.sorted(by: { $0.key < $1.key }) where host != BriefChipHosts.weather {
            var detail = BriefChipHosts.disclosure(host) + " You allowed this on \(date.string(from: at))."
            if host == BriefChipHosts.stock { detail += " It has no published terms for this use: personal use only, at most once a day unless you ask." }
            if host == BriefChipHosts.flightKeyed { detail += " Your key stays in the Keychain." }
            out.append(PrivacyLine(title: "Side panel · \(name(host))", detail: detail, kind: .leaves))
        }
        if brief.chips.contains(where: { $0.kind == .flight }) {
            out.append(PrivacyLine(title: "Side panel · Flights",
                                   detail: "A flight in Trips shows its date and the time to departure without fetching anything, unless you pick a live source for it. OpenSky Network is not used: its terms need a written agreement for this kind of use.",
                                   kind: .stays))
        }
        return out
    }
}

// MARK: - Export

public enum DataExport {
    public static let format = "counterphase-export-1"

    /// Settings, favourite writers, what you told it about you, teaching and other feedback, and the write log, as
    /// one JSON document. No mail content, no passwords or keys, no sync cursors.
    public static func json(_ store: CounterphaseStore, now: Date = Date()) throws -> Data {
        let doc: [String: Any] = try store.db.read { db in
            var settings: [String: Any] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT key, value FROM setting ORDER BY key") {
                let key: String = r["key"], value: String = r["value"]
                guard !key.hasPrefix("sync:") else { continue }
                settings[key] = (try? JSONSerialization.jsonObject(with: Data(value.utf8), options: [.fragmentsAllowed])) ?? value
            }
            let feedback: [[String: Any]] = try Row.fetchAll(db, sql: "SELECT ts, kind, msg_id, sender, payload FROM feedback ORDER BY id").map { r in
                var e: [String: Any] = ["ts": r["ts"] as Int, "kind": r["kind"] as String]
                if let id = r["msg_id"] as Int64? { e["msg_id"] = id }
                if let s = r["sender"] as String? { e["sender"] = s }
                e["payload"] = (try? JSONSerialization.jsonObject(with: Data(((r["payload"] as String?) ?? "{}").utf8))) ?? [:]
                return e
            }
            let writes: [[String: Any]] = try Row.fetchAll(db, sql: "SELECT ts, account, folder, uid, action, result FROM write_log ORDER BY id").map { r in
                var e: [String: Any] = ["ts": r["ts"] as Int, "account": r["account"] as String, "folder": r["folder"] as String,
                                        "action": r["action"] as String, "result": r["result"] as String]
                if let uid = r["uid"] as Int64? { e["uid"] = uid }
                return e
            }
            return ["format": format, "exported_at": Int(now.timeIntervalSince1970), "settings": settings, "feedback": feedback,
                    "write_log": writes]
        }
        return try JSONSerialization.data(withJSONObject: doc, options: [.prettyPrinted, .sortedKeys])
    }
}

// MARK: - Wipe

/// Removes every secret this app saved. `KeychainStore` deletes every item under its service; tests pass a fake.
public protocol SecretWiping: Sendable {
    func deleteAll() throws
}

extension KeychainStore: SecretWiping {
    public func deleteAll() throws {
        for account in try accountNames() { try delete(account) }
    }
}

/// The files "Delete everything" removes besides the database and the Keychain (final review, 3 December 2026, Fable
/// S1). Each is Counterphase's own: its caches and downloaded models, the temporary files it wrote (opened attachments,
/// invitations, imports), its folders in ~/.counterphase and its preferences domain. Tests pass temporary folders.
public struct WipeFiles: Sendable {
    /// Folders removed whole: picture caches, downloaded models, the app's own cache folder.
    public var folders: [URL]
    /// The temporary folder, and the names Counterphase gives what it writes there.
    public var temporary: URL?
    public static let temporaryPrefixes = ["counterphase-attachments", "counterphase-invite-", "counterphase-feed-event-",
                                           "counterphase-import-"]
    /// ~/.counterphase: only its inbox, held, grants and the helper's link; the folder itself only if then empty.
    public var agentHome: AgentHome?
    /// The preferences domain (window layout, reply autosave, choices kept outside the store).
    public var defaultsDomain: String?
    public var removeDefaults: @Sendable (String) -> Void

    public init(folders: [URL] = [], temporary: URL? = nil, agentHome: AgentHome? = nil, defaultsDomain: String? = nil,
                removeDefaults: @escaping @Sendable (String) -> Void = { _ in }) {
        self.folders = folders; self.temporary = temporary; self.agentHome = agentHome; self.defaultsDomain = defaultsDomain
        self.removeDefaults = removeDefaults
    }

    public static let none = WipeFiles()

    /// The app's own: storage locations from Settings → Storage, the bundle's cache folder, Companion data and journal,
    /// the temporary folder, the real home's ~/.counterphase and the bundle's defaults domain.
    public static func live(locations: StorageLocations = .live, bundleID: String? = Bundle.main.bundleIdentifier) -> WipeFiles {
        var folders = locations.feedImages + locations.articles + [locations.builtInModel, locations.gliner, locations.speechModel].compactMap { $0 }
        if let bundleID, let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
            folders.append(caches.appending(path: bundleID, directoryHint: .isDirectory))
        }
        folders.append(CompanionSettings.folder())
        folders.append(CompanionSettings.journalURL())
        return WipeFiles(folders: folders, temporary: FileManager.default.temporaryDirectory,
                         agentHome: AgentHome(home: AgentHome.realHome()), defaultsDomain: bundleID,
                         removeDefaults: { UserDefaults.standard.removePersistentDomain(forName: $0) })
    }
}

/// What a wipe could not remove (Delete everything again retries). Empty when everything went.
public struct WipeOutcome: Sendable, Hashable {
    public var leftovers: [String] = []
    public init() {}
}

public enum DataWiper {
    /// What "Delete everything" removes, as the confirmation lists it.
    public static let removes = [
        "Mail copies, decisions, summaries, teaching, notes and settings, with the database compacted so nothing deleted stays in its free space",
        "Saved passwords, sign-ins and agent keys in the Keychain",
        "Downloaded models (the built-in assistant and the sorting model) and picture caches",
        "Attachments opened from mail, invitations and other temporary files",
        "Counterphase's agent inbox in ~/.counterphase (connected agents can no longer send)",
        "Window layout and other preferences kept on this Mac",
    ]

    /// Empties every table in the store (mail, decisions, summaries, feedback, settings, logs) with secure delete on,
    /// compacts it (VACUUM) and truncates its write-ahead log, so deleted rows do not linger in free pages or in -wal;
    /// removes every password and key from the Keychain, the downloaded models, caches, temporary files, the agent
    /// inbox and the preferences domain. The mailboxes themselves are not touched. Onboarding shows again afterwards,
    /// because its record lives in the store. Throws only when the store or the Keychain could not be emptied; files
    /// that could not be removed are listed in the outcome.
    @discardableResult
    public static func wipe(_ store: CounterphaseStore, secrets: any SecretWiping, models: GLiNERModelStore?,
                            files: WipeFiles = .none) throws -> WipeOutcome {
        var outcome = WipeOutcome()
        try store.db.writeWithoutTransaction { db in
            let secureDelete = try Int.fetchOne(db, sql: "PRAGMA secure_delete") ?? 0
            try db.execute(sql: "PRAGMA secure_delete = ON")
            defer { try? db.execute(sql: "PRAGMA secure_delete = \(secureDelete)") }
            try db.inTransaction {
                let tables = try String.fetchAll(db, sql: """
                    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'grdb_%'
                      AND name NOT LIKE 'search_fts_%'
                    """)
                // The search index's own shadow tables (search_fts_*) empty with it; touching them directly would corrupt it.
                // Deleting every table in one transaction keeps it all-or-nothing.
                for t in tables { try db.execute(sql: "DELETE FROM \"\(t)\"") }
                return .commit
            }
            // Free pages and the log still hold what was deleted: rebuild the file and empty the log.
            do {
                try db.execute(sql: "VACUUM")
                try db.checkpoint(.truncate)
            } catch {
                outcome.leftovers.append("the database file could not be compacted (\(error.localizedDescription))")
            }
        }
        let nonEmpty = try nonEmptyTables(store)
        if !nonEmpty.isEmpty {
            outcome.leftovers.append("the store was not empty after wiping (\(nonEmpty.joined(separator: ", ")))")
        }
        try secrets.deleteAll()
        try models?.remove()
        let fm = FileManager.default
        func remove(_ url: URL, _ label: String) {
            guard fm.fileExists(atPath: url.path) || (try? fm.destinationOfSymbolicLink(atPath: url.path)) != nil else { return }
            do { try fm.removeItem(at: url) } catch { outcome.leftovers.append(label) }
        }
        for folder in files.folders { remove(folder, folder.lastPathComponent) }
        if let tmp = files.temporary {
            for name in (try? fm.contentsOfDirectory(atPath: tmp.path)) ?? []
            where WipeFiles.temporaryPrefixes.contains(where: { name.hasPrefix($0) }) {
                remove(tmp.appending(path: name), "temporary file \(name)")
            }
        }
        if let home = files.agentHome {
            for dir in [home.inbox, home.held, home.grants] { remove(dir, "~/.counterphase/\(dir.lastPathComponent)") }
            if (try? fm.destinationOfSymbolicLink(atPath: home.helperLink.path)) != nil { remove(home.helperLink, "the helper's link") }
            rmdir(home.bin.path)            // only if empty: nothing that is not Counterphase's is removed
            rmdir(home.root.path)
        }
        if let domain = files.defaultsDomain { files.removeDefaults(domain) }
        return outcome
    }

    /// Returns any user table that still contains rows after a wipe (S3 verification).
    public static func nonEmptyTables(_ store: CounterphaseStore) throws -> [String] {
        try store.db.read { db in
            let tables = try String.fetchAll(db, sql: """
                SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'grdb_%'
                  AND name NOT LIKE 'search_fts_%'
                """)
            var nonEmpty: [String] = []
            for t in tables {
                if (try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM \"\(t)\"") ?? 0) > 0 {
                    nonEmpty.append(t)
                }
            }
            return nonEmpty.sorted()
        }
    }
}
