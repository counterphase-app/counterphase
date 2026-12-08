// Filed folders (3 December 2026): mail that server rules or Apple Mail rules file into the owner's own folders
// (Newsletters, Receipts, Family…) shows in the feed, sorted like any other mail. "Done" folders (Archive, Sent, Drafts,
// Junk, Trash) stay context only. Per account the owner chooses: Inbox only, All folders (every folder the server
// lists except the done ones and the server's own views, including folders created later) or Choose (the switches).
//
// The choice is turned into `feed_folder` rows, which the store's inbox query reads. Gmail: when All Mail is read, a
// label folder is not read again; All Mail's labels say what is filed there (the same labels logic as the inbox).

import CounterphaseStore
import Foundation

/// Which filed folders of an account show in the feed.
public enum FolderChoice: String, Codable, Sendable, CaseIterable {
    /// Only the inbox, as before 3 December 2026.
    case inboxOnly
    /// Every filed folder the server lists, including ones created later.
    case all
    /// The folders switched on.
    case choose
}

extension MailFolder {
    /// The role of a server folder known only by name. Unknown folders are filed (a user's folder), not archive: only
    /// the account's archive (and folders under it) or a folder called Archive is archive. `\Archive` and the other
    /// special-use attributes are read from the listing (`FeedFolders.discover`).
    public static func guessRole(_ name: String, archive: String? = nil) -> FolderRole {
        if name.uppercased() == "INBOX" { return .inbox }
        let words = Set(name.lowercased().split(whereSeparator: { !$0.isLetter }).map(String.init))
        if !words.isDisjoint(with: ["draft", "drafts"]) { return .drafts }
        if !words.isDisjoint(with: ["trash", "deleted", "bin"]) { return .trash }
        if !words.isDisjoint(with: ["junk", "spam"]) { return .junk }
        if words.contains("sent") { return .sent }
        if let archive, name == archive || name.hasPrefix(archive + "/") || name.hasPrefix(archive + ".") { return .archive }
        let first = name.split(whereSeparator: { $0 == "/" || $0 == "." }).first.map { $0.lowercased() } ?? ""
        if first == "archive" || first == "archives" { return .archive }
        if words.contains(where: { $0.hasPrefix("newsletter") }) { return .newsletters }
        return .filed
    }
}

public enum FeedFolders {
    /// Special-use attributes (RFC 6154, lower case as listed) of folders that never show: done folders, and views of
    /// mail that lives elsewhere (All Mail, Starred/Flagged, Important).
    static let notShown: Set<String> = ["\\all", "\\archive", "\\drafts", "\\sent", "\\junk", "\\trash", "\\flagged", "\\important"]

    static func key(_ account: String) -> String { "mail.filedFolders." + account }

    /// The listed folders that would show under "All folders", in the server's order: not the inbox, not a done folder
    /// or a server view (by attribute, by Gmail's `[Gmail]/` prefix, by its configured role or by name).
    public static func discover(_ listed: [(name: String, attributes: Set<String>)], account: MailAccount) -> [String] {
        let archive = account.folder(.archive)?.name
        return listed.compactMap { f in
            if f.name.uppercased() == "INBOX" || !f.attributes.isDisjoint(with: notShown) { return nil }
            if f.name.hasPrefix("[Gmail]/") || f.name.hasPrefix("[Google Mail]/") { return nil }
            let role = account.folders.first { $0.name == f.name }?.role ?? MailFolder.guessRole(f.name, archive: archive)
            return role.isFiled ? f.name : nil
        }
    }

    /// The filed folders the last listing found (names only; no mail content).
    public static func discovered(account: String, in store: CounterphaseStore) -> [String] {
        ((try? store.setting(key(account), as: [String].self)) ?? nil) ?? []
    }

    static func saveDiscovered(_ names: [String], account: String, in store: CounterphaseStore) throws {
        if discovered(account: account, in: store) == names { return }
        try store.setSetting(key(account), json: names)
    }

    /// The filed folders whose mail shows, by the account's choice. Under "All folders": every configured filed folder
    /// and every discovered one (role guessed by name).
    public static func shown(_ account: MailAccount, discovered: [String]) -> [MailFolder] {
        switch account.folderChoice {
        case .inboxOnly:
            return []
        case .choose:
            return account.folders.filter { $0.role.isFiled && $0.sync }
        case .all:
            let archive = account.folder(.archive)?.name
            var out = account.folders.filter(\.role.isFiled).map { MailFolder($0.name, $0.role, sync: true) }
            for name in discovered where !account.folders.contains(where: { $0.name == name }) && !out.contains(where: { $0.name == name }) {
                let role = MailFolder.guessRole(name, archive: archive)
                if role.isFiled { out.append(MailFolder(name, role, sync: true)) }
            }
            return out
        }
    }

    /// Gmail with All Mail read: labels stand for the folders, which are not read again.
    static func byLabel(_ account: MailAccount) -> Bool {
        account.provider == .gmail && account.syncedFolders.contains { $0.role == .all }
    }

    /// The folders the full sync reads: the switched-on ones, then the shown filed folders not among them (on Gmail
    /// with All Mail, label folders are left to All Mail's labels).
    public static func toRead(_ account: MailAccount, discovered: [String]) -> [MailFolder] {
        let label = byLabel(account)
        var out = account.syncedFolders.filter { !(label && $0.role.isFiled) }
        guard !label else { return out }
        for f in shown(account, discovered: discovered) where !out.contains(where: { $0.name == f.name }) { out.append(f) }
        return out
    }

    /// Writes the account's shown folders to the store, from the last listing. A folder switched off leaves at once:
    /// its copies are retired (unless the sync still reads it), so its mail leaves Mail and Search without waiting for
    /// the next sync; switching it on again reads it afresh.
    public static func apply(_ account: MailAccount, in store: CounterphaseStore,
                             now: Int = Int(Date().timeIntervalSince1970)) throws {
        let found = discovered(account: account.id, in: store)
        let names = Set(shown(account, discovered: found).map(\.name))
        let before = (try store.feedFolders())[account.id] ?? []
        try store.setFeedFolders(account: account.id, names)
        let read = Set(toRead(account, discovered: found).map(\.name))
        for gone in before.subtracting(names) where !read.contains(gone) {
            try store.retireFolder(account: account.id, folder: gone, now: now)
        }
    }

    /// Every account's shown folders, and none for accounts that are gone.
    public static func applyAll(_ accounts: [MailAccount], in store: CounterphaseStore) throws {
        for a in accounts { try apply(a, in: store) }
        for gone in try store.feedFolders().keys where !accounts.contains(where: { $0.id == gone }) {
            try store.setFeedFolders(account: gone, [])
        }
    }
}
