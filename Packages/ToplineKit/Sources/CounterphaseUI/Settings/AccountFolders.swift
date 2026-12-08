// Settings → Accounts, without the views: which folders an account shows, in which group, under which friendly name,
// the one-line summary ("Shows Inbox and 6 folders", 3 December 2026) and the connection status. 2 December 2026: the
// four-column grid of raw IMAP names became one calm line per account and a single-column sheet.

import Foundation
import CounterphaseMail
import CounterphaseStore
import CounterphaseCore

/// One folder row in the Change… sheet.
public struct AccountFolderRow: Equatable, Sendable, Identifiable {
    /// The server's own name ("[Gmail]/Sent Mail"): the key for `setSync`, shown only on hover.
    public var name: String
    /// What the row says ("Sent Mail", "Archive › 2025").
    public var title: String
    /// The role in a few faint words on the same line, or nil when the title already says it.
    public var role: String?
    public var folderRole: FolderRole?
    /// Read (done folders, as context) or shown in the feed (filed folders), as the account's choice has it.
    public var sync: Bool
    public var group: AccountFolders.Group
    /// The switch can be changed: always for done folders, for filed folders only under Choose.
    public var editable = true
    public var id: String { name }
}

public enum AccountFolders {
    public enum Group: Int, CaseIterable, Sendable, Comparable {
        case main, filed, other, notByDefault

        public var title: String {
            switch self {
            case .main: "Main"
            case .filed: "Your folders"
            case .other: "Other folders"
            case .notByDefault: "Not read by default"
            }
        }

        /// Said on hover over the group's title.
        public var help: String {
            switch self {
            case .main: "The inbox, and what tells Counterphase what you replied to and filed away"
            case .filed: "Folders you or your mail rules file into. Their mail shows in Counterphase, sorted like the rest"
            case .other: "Read as context only; never shown in the feed"
            case .notByDefault: "Junk and Trash are not read unless you switch them on"
            }
        }

        public static func < (a: Group, b: Group) -> Bool { a.rawValue < b.rawValue }
    }

    /// Said once, in the sheet.
    public static let serverNote = "Folders the server lacks are skipped, never created. Look up lists what is really there."

    /// The choice's short label and its explanation, for the segmented control.
    public static func label(_ choice: FolderChoice) -> String {
        switch choice {
        case .inboxOnly: "Inbox only"
        case .all: "All folders"
        case .choose: "Choose"
        }
    }

    public static func help(_ choice: FolderChoice) -> String {
        switch choice {
        case .inboxOnly: "Only the inbox shows. Your folders are still read as context"
        case .all: "Every folder you or your rules file into shows, including folders you make later. Archive, Sent, Drafts, Junk and Trash never do"
        case .choose: "Only the folders you switch on show"
        }
    }

    /// Inbox only, All folders or Choose. Switching to Choose starts from what All folders showed, so nothing
    /// disappears until a switch is turned off. Shared by Settings → Accounts and onboarding.
    public static func choose(_ choice: FolderChoice, for a: inout MailAccount, discovered: [String]) {
        if choice == .choose, a.folderChoice == .all {
            for f in FeedFolders.shown(a, discovered: discovered) {
                if let i = a.folders.firstIndex(where: { $0.name == f.name }) { a.folders[i].sync = true } else { a.folders.append(f) }
            }
        }
        a.folderChoice = choice
    }

    /// Switches reading one folder on or off; for a filed folder, showing it in the feed (under Choose).
    public static func setSync(_ on: Bool, folder: String, in a: inout MailAccount) {
        if let i = a.folders.firstIndex(where: { $0.name == folder }) { a.folders[i].sync = on }
        else if on { a.folders.append(MailFolder(folder, MailFolder.guessRole(folder, archive: a.folder(.archive)?.name), sync: true)) }
    }

    /// The rows for an account: its configured folders (not Drafts, which only serve replies) and any other folder
    /// the server listed (`serverFolders` from Look up, `discovered` from the last sync), grouped Main (Inbox, All
    /// Mail, Sent, the archive), Your folders (filed: shown in the feed), Other folders (more archives, read as
    /// context), Not read by default (Junk, Spam, Trash). Filed switches follow the choice: on under All folders, off
    /// under Inbox only, the owner's under Choose.
    public static func rows(_ account: MailAccount, serverFolders: [String] = [], discovered: [String] = [],
                            specialUse: [FolderRole: String] = [:]) -> [AccountFolderRow] {
        let primaryArchive = account.folders.first { $0.role == .archive }?.name
        // The server's special-use attributes name a localised Trash or Junk ("Corbeille") that names alone cannot.
        let byAttribute = Dictionary(specialUse.map { ($0.value, $0.key) }, uniquingKeysWith: { a, _ in a })
        // A folder Look up just found shows under All folders too (the next sync reads it).
        let looked = serverFolders.filter { !$0.hasPrefix("[Gmail]") && !$0.hasPrefix("[Google Mail]") }
        let shown = Set(FeedFolders.shown(account, discovered: discovered + looked).map(\.name))
        var rows: [AccountFolderRow] = []
        func add(_ name: String, role: FolderRole, sync: Bool, guessed: Bool) {
            var r = row(name, role: role, sync: sync, primaryArchive: primaryArchive, guessed: guessed)
            if role.isFiled {
                r.sync = shown.contains(name)
                r.editable = account.folderChoice == .choose
            }
            rows.append(r)
        }
        func key(_ n: String) -> String { n.uppercased() == "INBOX" ? "INBOX" : n }
        // With the server's listing at hand, a configured folder it lacks is not shown (it is skipped at sync anyway).
        let listed = Set(serverFolders.map(key))
        for f in account.folders where f.role != .drafts && (listed.isEmpty || f.role == .inbox || listed.contains(key(f.name))) {
            add(f.name, role: f.role, sync: f.sync, guessed: false)
        }
        for n in serverFolders + discovered where !account.folders.contains(where: { key($0.name) == key(n) })
            && !rows.contains(where: { key($0.name) == key(n) }) {
            let guess = byAttribute[n] ?? MailFolder.guessRole(n, archive: primaryArchive)
            if guess == .drafts || n.hasPrefix("[Gmail]") || n.hasPrefix("[Google Mail]") { continue }
            add(n, role: guess, sync: false, guessed: true)
        }
        // Stable within a group: Main in role order (Inbox, All Mail, Sent, Archive), the rest as configured.
        let mainOrder: [FolderRole] = [.inbox, .all, .sent, .archive]
        return rows.enumerated().sorted { a, b in
            if a.element.group != b.element.group { return a.element.group < b.element.group }
            if a.element.group == .main {
                let ra = a.element.folderRole.flatMap(mainOrder.firstIndex) ?? 9, rb = b.element.folderRole.flatMap(mainOrder.firstIndex) ?? 9
                if ra != rb { return ra < rb }
            }
            return a.offset < b.offset
        }.map(\.element)
    }

    /// "Shows Inbox and 6 folders": what the feed shows. Under All folders before any listing: "Shows Inbox and all
    /// your folders".
    public static func summary(_ account: MailAccount, discovered: [String] = []) -> String {
        let inbox = account.folders.contains { ($0.role == .inbox || $0.role == .all) && $0.sync }
        // Under All folders, the folders the server really has (configured ones it lacks are skipped at sync).
        let shown = FeedFolders.shown(account, discovered: discovered)
        let count = account.folderChoice == .all ? shown.filter { discovered.contains($0.name) }.count : shown.count
        var parts: [String] = inbox ? ["Inbox"] : []
        if account.folderChoice == .all, discovered.isEmpty {
            parts.append("all your folders")
        } else if count > 0 {
            parts.append(count == 1 ? "1 folder" : "\(count) folders")
        }
        guard !parts.isEmpty else { return "Shows nothing yet" }
        return "Shows " + parts.joined(separator: " and ")
    }

    /// The summary's hover: the folders shown, then what is read as context.
    public static func summaryHelp(_ account: MailAccount, discovered: [String] = []) -> String {
        let all = rows(account, discovered: discovered)
        let shown = all.filter { $0.group == .filed && $0.sync }.map(\.title)
        let context = all.filter { $0.sync && $0.group != .filed && $0.folderRole != .inbox && $0.folderRole != .all }.map(\.title)
        var out = shown.isEmpty ? "Shows the inbox" : "Shows the inbox, " + shown.joined(separator: ", ")
        if !context.isEmpty { out += ". Reads " + context.joined(separator: ", ") + " as context" }
        return out
    }

    /// "Archive/2025" → "Archive › 2025"; "[Gmail]/Sent Mail" → "Sent Mail"; "INBOX" → "Inbox".
    public static func friendlyName(_ name: String) -> String {
        if name.uppercased() == "INBOX" { return "Inbox" }
        var n = name
        for prefix in ["[Gmail]/", "[Google Mail]/"] where n.hasPrefix(prefix) { n.removeFirst(prefix.count) }
        var parts = n.split(separator: "/").map(String.init)
        if parts.first?.uppercased() == "INBOX" { parts[0] = "Inbox" }
        return parts.isEmpty ? name : parts.joined(separator: " › ")
    }

    /// The role in a few words, or nil when the folder's name already says it ("Junk" needs no "junk mail").
    public static func roleWords(_ role: FolderRole?, title: String) -> String? {
        guard let role else { return nil }
        let (words, keys): (String, [String]) = switch role {
        case .inbox: ("new mail", ["inbox"])
        case .all: ("every mail, with its labels", [])
        case .sent: ("what you replied to", [])
        case .archive: ("filed away", ["archive"])
        case .later: ("to read later", ["later"])
        case .newsletters: ("newsletters", ["newsletter"])
        case .important: ("marked important", ["important"])
        case .starred: ("starred", ["starred", "flagged"])
        case .junk: ("junk mail", ["junk", "spam"])
        case .trash: ("deleted mail", ["trash", "deleted", "bin"])
        case .drafts: ("drafts", ["draft"])
        case .filed: ("", [])
        }
        let t = title.lowercased()
        // Inbox explains itself; a nested archive ("Archive › 2025") too; a user folder's name is its role.
        if role == .inbox && t == "inbox" || words.isEmpty { return nil }
        return keys.contains(where: { t.contains($0) }) ? nil : words
    }

    private static func row(_ name: String, role: FolderRole?, sync: Bool, primaryArchive: String?, guessed: Bool = false) -> AccountFolderRow {
        let group: Group = switch role {
        case .inbox, .all, .sent: .main
        case .archive where name == primaryArchive: .main
        case .junk, .trash: .notByDefault
        case let r? where r.isFiled: .filed
        default: .other
        }
        let title = friendlyName(name)
        return AccountFolderRow(name: name, title: title, role: guessed && role == nil ? nil : roleWords(role, title: title),
                                folderRole: role, sync: sync, group: group)
    }
}

/// How an account's last sync went, for the dot on its card.
public enum AccountConnection: Equatable, Sendable {
    case connected(lastSync: Timestamp)
    case failed(lastSync: Timestamp)
    case notSyncedYet
    case noPassword

    public var label: String {
        switch self {
        case .connected: "Connected"
        case .failed: "Sync failed"
        case .notSyncedYet: "Not synced yet"
        case .noPassword: "No password"
        }
    }

    /// The newest sync of this account decides: any folder error then is a failure (a skipped, missing folder is not).
    public static func of(_ account: MailAccount, runs: [SyncRun], hasLogin: Bool) -> AccountConnection {
        if !hasLogin && !account.usesOAuth { return .noPassword }
        let mine = runs.filter { $0.account == account.id }
        guard let newest = mine.map(\.ts).max() else { return .notSyncedYet }
        // The folders of one sync are read within minutes of each other.
        let latest = mine.filter { newest - $0.ts < 600 }
        return latest.contains { $0.error != nil } ? .failed(lastSync: newest) : .connected(lastSync: newest)
    }
}
