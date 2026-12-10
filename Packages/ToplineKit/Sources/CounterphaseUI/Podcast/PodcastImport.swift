// Import podcasts (0.1.2): bring your shows over from another podcast app. Seven choices, each with its own way in:
// Apple Podcasts' own library file (read only, on a copy), Overcast's OPML with its played and progress marks, the
// OPML that Castro, Pocket Casts and Tripod export, Spotify's data export (or pasted show links and names, matched
// to public feeds in Apple's directory) and any other OPML or pasted feed list. Everything here is pure or reads
// files; matching against the directory lives in PodcastImportResolver. Nothing is followed until the reader confirms
// a preview checklist.

import CounterphaseConfig
import CounterphaseCore
import Foundation
import CounterphaseStore
import GRDB

// MARK: - The apps

public enum PodcastImportApp: String, Sendable, CaseIterable, Identifiable, Hashable {
    case apple, overcast, castro, pocketCasts, tripod, spotify, other

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .apple: "Apple Podcasts"
        case .overcast: "Overcast"
        case .castro: "Castro"
        case .pocketCasts: "Pocket Casts"
        case .tripod: "Tripod"
        case .spotify: "Spotify"
        case .other: "Other app"
        }
    }

    public var symbol: String {
        switch self {
        case .apple: "apple.logo"
        case .overcast: "dot.radiowaves.left.and.right"
        case .castro: "tray.full"
        case .pocketCasts: "antenna.radiowaves.left.and.right"
        case .tripod: "headphones"
        case .spotify: "waveform"
        case .other: "doc.text"
        }
    }

    /// The steps to get a file out of the app, in plain words.
    public var steps: [String] {
        switch self {
        case .apple:
            ["Quit Apple Podcasts, so its library is up to date.",
             "Click Choose library… and open the folder Counterphase suggests (Group Containers › …groups.com.apple.podcasts › Documents).",
             "Select MTLibrary.sqlite, or the Documents folder that holds it."]
        case .overcast:
            ["Open overcast.fm in your browser and sign in.",
             "Click Account, then “All data” under Export (OPML). The file includes which episodes you played.",
             "Choose that file here."]
        case .castro:
            ["In Castro, open Settings › User Data › Export Subscriptions.",
             "Save or AirDrop the OPML file to this Mac, then choose it here."]
        case .pocketCasts:
            ["In Pocket Casts, open Profile › Settings › Import & Export › Export Podcasts.",
             "Save the OPML file to this Mac, then choose it here."]
        case .tripod:
            ["In Tripod, open Settings › Export subscriptions (OPML).",
             "Save the file to this Mac, then choose it here."]
        case .spotify:
            ["Spotify has no OPML. Request your data at spotify.com/account/privacy (Account data; it takes a few days).",
             "Unzip it and choose YourLibrary.json, or paste show links or names below.",
             "Each show is matched to its public feed in Apple's podcast directory. Spotify-only shows have none and are listed as such."]
        case .other:
            ["Export an OPML file from your podcast app (most have Export in Settings), and choose it here.",
             "Or paste feed addresses, one per line."]
        }
    }

    /// What the Choose button picks.
    public var fileButton: String {
        switch self {
        case .apple: "Choose library…"
        case .spotify: "Choose YourLibrary.json…"
        default: "Choose OPML file…"
        }
    }

    /// Whether the paste field is offered, and what it asks for.
    public var pastePrompt: String? {
        switch self {
        case .apple, .overcast: nil
        case .spotify: "Spotify show links or show names, one per line"
        case .other: "Feed addresses or podcast links, one per line"
        case .castro, .pocketCasts, .tripod: "Or paste show links or feed addresses, one per line"
        }
    }

    /// Where Apple Podcasts keeps its library on this Mac (the open panel starts here).
    public static var appleLibraryFolder: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appending(path: "Library/Group Containers/243LU875E5.groups.com.apple.podcasts/Documents", directoryHint: .isDirectory)
    }
}

// MARK: - What a file names

/// One show read from another app, before it is matched or followed.
public struct PodcastImportShow: Sendable, Hashable {
    public var title: String
    /// The show's RSS feed; nil until a Spotify show or a name is matched in the directory.
    public var feedURL: URL?
    public var publisher: String
    /// A link to look up (an Apple Podcasts, Overcast, Pocket Casts or Spotify page) when there is no feed yet.
    public var link: URL?
    /// Episodes marked played in the other app (GUIDs from Apple Podcasts, enclosure addresses from Overcast).
    public var played: [String]
    /// Episodes the other app lists and has not marked played.
    public var unplayed: [String]
    /// Seconds into an episode, keyed like `played`, where the other app says (Overcast's `progress`).
    public var progress: [String: Int]
    /// Why no feed was found, once the directory was asked (a Spotify exclusive, no match, the directory busy).
    public var problem: String?

    public init(title: String, feedURL: URL? = nil, publisher: String = "", link: URL? = nil, played: [String] = [],
                unplayed: [String] = [], progress: [String: Int] = [:], problem: String? = nil) {
        self.title = title; self.feedURL = feedURL; self.publisher = publisher; self.link = link
        self.played = played; self.unplayed = unplayed; self.progress = progress; self.problem = problem
    }
}

public enum PodcastImportError: Error, Equatable, CustomStringConvertible {
    case notALibrary
    case notOPML
    case notSpotify
    case empty

    public var description: String {
        switch self {
        case .notALibrary: "That is not Apple Podcasts' library. Choose MTLibrary.sqlite, or the Documents folder that holds it."
        case .notOPML: "That file is not OPML (a list of shows)."
        case .notSpotify: "That file is not Spotify's YourLibrary.json. Paste show links or names instead."
        case .empty: "No shows were found in it."
        }
    }
}

// MARK: Apple Podcasts

public enum ApplePodcastsLibrary {
    public static let fileName = "MTLibrary.sqlite"

    /// The library file in what the reader chose: the file itself, or a folder holding it (directly or in Documents).
    public static func libraryFile(in chosen: URL) -> URL? {
        let fm = FileManager.default
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: chosen.path, isDirectory: &isDir) else { return nil }
        if !isDir.boolValue { return chosen }
        for candidate in [chosen.appending(path: fileName), chosen.appending(path: "Documents/\(fileName)")]
        where fm.fileExists(atPath: candidate.path) { return candidate }
        return nil
    }

    /// The subscribed shows with a feed, and their played and unplayed episode GUIDs. The database (and its WAL, so
    /// recent subscriptions are seen) is copied to a temporary folder and the copy opened read only; Apple Podcasts'
    /// own file is never opened for writing.
    public static func read(_ chosen: URL) throws -> [PodcastImportShow] {
        guard let file = libraryFile(in: chosen) else { throw PodcastImportError.notALibrary }
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appending(path: "counterphase-podcast-import-\(UUID().uuidString)", directoryHint: .isDirectory)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dir) }
        let copy = dir.appending(path: fileName)
        try fm.copyItem(at: file, to: copy)
        for suffix in ["-wal", "-shm"] {
            let side = URL(fileURLWithPath: file.path + suffix)
            if fm.fileExists(atPath: side.path) { try? fm.copyItem(at: side, to: URL(fileURLWithPath: copy.path + suffix)) }
        }
        return try readDatabase(at: copy)
    }

    /// Reads an Apple Podcasts database in place, read only (`SQLITE_OPEN_READONLY`). Columns differ between macOS
    /// versions, so the ones used are looked up first.
    public static func readDatabase(at url: URL) throws -> [PodcastImportShow] {
        var config = Configuration()
        config.readonly = true
        config.label = "ApplePodcastsImport"
        let queue: DatabaseQueue
        do { queue = try DatabaseQueue(path: url.path, configuration: config) } catch { throw PodcastImportError.notALibrary }
        do {
            return try queue.read { db in
                guard try db.tableExists("ZMTPODCAST") else { throw PodcastImportError.notALibrary }
                let showColumns = Set(try db.columns(in: "ZMTPODCAST").map { $0.name.uppercased() })
                guard showColumns.contains("ZFEEDURL") else { throw PodcastImportError.notALibrary }
                func col(_ name: String) -> String { showColumns.contains(name) ? name : "NULL" }
                var sql = "SELECT Z_PK AS pk, \(col("ZUUID")) AS uuid, \(col("ZTITLE")) AS title, ZFEEDURL AS feed, \(col("ZAUTHOR")) AS author FROM ZMTPODCAST WHERE ZFEEDURL IS NOT NULL AND ZFEEDURL != ''"
                if showColumns.contains("ZSUBSCRIBED") { sql += " AND ZSUBSCRIBED = 1" }
                if showColumns.contains("ZHIDDEN") { sql += " AND COALESCE(ZHIDDEN, 0) = 0" }
                sql += " ORDER BY \(col("ZTITLE")) COLLATE NOCASE"
                let rows = try Row.fetchAll(db, sql: sql)
                let episodes = try episodeMarks(db)
                var out: [PodcastImportShow] = []
                for r in rows {
                    let raw: String = r["feed"] ?? ""
                    guard let feed = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)), feed.host != nil else { continue }
                    let pk: Int64 = r["pk"] ?? 0
                    let uuid: String? = r["uuid"]
                    let marks = episodes.byPK[pk] ?? uuid.flatMap { episodes.byUUID[$0] } ?? ([], [])
                    out.append(PodcastImportShow(title: ((r["title"] as String?) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                                                 feedURL: feed, publisher: ((r["author"] as String?) ?? "").trimmingCharacters(in: .whitespaces),
                                                 played: marks.played, unplayed: marks.unplayed))
                }
                return out
            }
        } catch let e as PodcastImportError { throw e } catch { throw PodcastImportError.notALibrary }
    }

    private struct Marks {
        var byPK: [Int64: (played: [String], unplayed: [String])] = [:]
        var byUUID: [String: (played: [String], unplayed: [String])] = [:]
    }

    /// Played and unplayed GUIDs per show, keyed by the show's row or its UUID (newer libraries link episodes by UUID).
    private static func episodeMarks(_ db: Database) throws -> Marks {
        var marks = Marks()
        guard try db.tableExists("ZMTEPISODE") else { return marks }
        let c = Set(try db.columns(in: "ZMTEPISODE").map { $0.name.uppercased() })
        guard c.contains("ZGUID") else { return marks }
        let link: String
        if c.contains("ZPODCAST") { link = "ZPODCAST" } else if c.contains("ZPODCASTUUID") { link = "ZPODCASTUUID" } else { return marks }
        var playedTerms: [String] = []
        if c.contains("ZHASBEENPLAYED") { playedTerms.append("COALESCE(ZHASBEENPLAYED, 0) = 1") }
        if c.contains("ZPLAYCOUNT") { playedTerms.append("COALESCE(ZPLAYCOUNT, 0) > 0") }
        let played = playedTerms.isEmpty ? "0" : "(" + playedTerms.joined(separator: " OR ") + ")"
        let rows = try Row.fetchAll(db, sql: "SELECT \(link) AS show, ZGUID AS guid, \(played) AS played FROM ZMTEPISODE WHERE ZGUID IS NOT NULL AND ZGUID != '' ORDER BY Z_PK")
        for r in rows {
            let guid: String = r["guid"]
            let isPlayed: Bool = r["played"] ?? false
            if link == "ZPODCAST", let pk: Int64 = r["show"] {
                if isPlayed { marks.byPK[pk, default: ([], [])].played.append(guid) } else { marks.byPK[pk, default: ([], [])].unplayed.append(guid) }
            } else if let uuid: String = r["show"] {
                if isPlayed { marks.byUUID[uuid, default: ([], [])].played.append(guid) } else { marks.byUUID[uuid, default: ([], [])].unplayed.append(guid) }
            }
        }
        return marks
    }
}

// MARK: OPML (any app, with Overcast's episode marks)

public enum PodcastOPML {
    /// Shows in an OPML file. Overcast nests `<outline type="podcast-episode" played="1" progress="…"/>` under each
    /// show; those become its played and unplayed episodes (keyed by enclosure address, else Overcast's page).
    public static func parse(_ data: Data) throws -> [PodcastImportShow] {
        let shows: [PodcastImportShow]
        do {
            shows = try parseStrict(data)
        } catch PodcastImportError.notOPML {
            guard let repaired = OPML.repair(data), repaired != data else { throw PodcastImportError.notOPML }
            shows = try parseStrict(repaired)
        }
        guard !shows.isEmpty else { throw PodcastImportError.empty }
        return shows
    }

    static func parseStrict(_ data: Data) throws -> [PodcastImportShow] {
        let d = Delegate()
        let parser = XMLParser(data: data)
        parser.shouldResolveExternalEntities = false
        parser.delegate = d
        guard parser.parse(), d.sawOPML else { throw PodcastImportError.notOPML }
        return d.shows
    }

    final class Delegate: NSObject, XMLParserDelegate {
        var sawOPML = false
        var shows: [PodcastImportShow] = []
        /// For each open outline: the index of the show it is, or nil for a folder or an episode.
        private var stack: [Int?] = []

        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?,
                    attributes: [String: String] = [:]) {
            let n = name.lowercased()
            if n == "opml" { sawOPML = true; return }
            guard n == "outline" else { return }
            let a = Dictionary(attributes.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { x, _ in x })
            let type = a["type"]?.lowercased() ?? ""
            if type == "podcast-episode" {
                if let show = stack.last(where: { $0 != nil }) ?? nil {
                    let key = [a["enclosureurl"], a["url"], a["overcasturl"]].compactMap { $0?.trimmingCharacters(in: .whitespaces) }
                        .first { !$0.isEmpty }
                    if let key {
                        if a["played"] == "1" { shows[show].played.append(key) } else { shows[show].unplayed.append(key) }
                        if let p = a["progress"].flatMap({ Int($0) }), p > 0 { shows[show].progress[key] = p }
                    }
                }
                stack.append(nil)
                return
            }
            let title = [a["title"], a["text"]].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty } ?? ""
            let raw = a["xmlurl"] ?? (["rss", "atom", "feed"].contains(type) ? a["url"] : nil)
            if let raw, type != "link" {
                let feed = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines))
                shows.append(PodcastImportShow(title: FeedParser.decodeEntities(title), feedURL: feed?.host != nil ? feed : nil))
                stack.append(shows.count - 1)
            } else {
                stack.append(nil)
            }
        }

        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
            if name.lowercased() == "outline", !stack.isEmpty { stack.removeLast() }
        }
    }
}

// MARK: Spotify

public enum SpotifyLibrary {
    /// The shows in Spotify's YourLibrary.json (or any export with a `shows` array of names, or of objects with a
    /// `name`, `publisher` and `uri`).
    public static func parse(_ data: Data) throws -> [PodcastImportShow] {
        guard let object = try? JSONSerialization.jsonObject(with: data), let dict = object as? [String: Any],
              let list = (dict["shows"] ?? dict["Shows"]) as? [Any] else { throw PodcastImportError.notSpotify }
        var out: [PodcastImportShow] = []
        var seen = Set<String>()
        for entry in list {
            var name = "", publisher = "", uri = ""
            if let s = entry as? String { name = s }
            if let o = entry as? [String: Any] {
                name = (o["name"] as? String) ?? (o["showName"] as? String) ?? ""
                publisher = (o["publisher"] as? String) ?? ""
                uri = (o["uri"] as? String) ?? ""
            }
            name = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty || !uri.isEmpty, seen.insert(name.lowercased() + "|" + uri).inserted else { continue }
            out.append(PodcastImportShow(title: name, publisher: publisher.trimmingCharacters(in: .whitespaces), link: showLink(uri)))
        }
        guard !out.isEmpty else { throw PodcastImportError.empty }
        return out
    }

    /// `spotify:show:<id>` or an open.spotify.com/show/<id> link, as the show's web page.
    public static func showLink(_ text: String) -> URL? {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("spotify:show:") {
            let id = String(s.dropFirst("spotify:show:".count))
            return isID(id) ? URL(string: "https://open.spotify.com/show/\(id)") : nil
        }
        guard let c = URLComponents(string: s.contains("://") ? s : "https://" + s), c.host?.lowercased() == "open.spotify.com" else { return nil }
        let parts = c.path.split(separator: "/").map(String.init).filter { !$0.hasPrefix("intl-") }
        guard parts.count >= 2, parts[0] == "show", isID(parts[1]) else { return nil }
        return URL(string: "https://open.spotify.com/show/\(parts[1])")
    }

    static func isID(_ s: String) -> Bool { !s.isEmpty && s.count <= 40 && s.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) } }
}

// MARK: Pasted lists

public enum PodcastPasted {
    /// One show per line: a feed address, a podcast app's link or a Spotify show link (looked up later), or a name.
    /// `names: false` (a file that is not OPML) keeps only addresses, so stray text is not searched for.
    public static func parse(_ text: String, names: Bool = true) -> [PodcastImportShow] {
        var out: [PodcastImportShow] = []
        var seen = Set<String>()
        for line in text.split(whereSeparator: \.isNewline) {
            let s = line.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "•-*·,;"))
                .trimmingCharacters(in: .whitespaces)
            guard !s.isEmpty, seen.insert(s.lowercased()).inserted else { continue }
            if let spotify = SpotifyLibrary.showLink(s) {
                out.append(PodcastImportShow(title: "", link: spotify))
            } else if PodcastDirectory.link(s) != nil {
                out.append(PodcastImportShow(title: "", link: URL(string: s.contains("://") ? s : "https://" + s)))
            } else if names, PodcastDirectory.looksLikeName(s) {
                out.append(PodcastImportShow(title: s))
            } else if let found = FeedURL.normalise(s), FeedAddress.isWeb(found.url) {
                out.append(PodcastImportShow(title: "", feedURL: found.url))
            }
        }
        return out
    }
}

// MARK: - The preview checklist

public struct PodcastImportRow: Sendable, Hashable, Identifiable {
    public enum Status: Sendable, Hashable {
        /// Ready to follow; ticked by default.
        case new
        /// Already in Feeds; shown, never ticked.
        case following
        /// No public feed (a Spotify exclusive, or no match in the directory), or an address Counterphase can't read.
        case unavailable(String)
    }

    public var id: String
    public var title: String
    public var feedURL: URL?
    public var publisher: String
    public var status: Status
    public var played: Int
    public var unplayed: Int

    public var host: String { feedURL?.host(percentEncoded: false)?.lowercased() ?? "" }
    public var isNew: Bool { status == .new }

    /// The grey line under the title: the publisher, the feed's site, and the listening marks found.
    public var detail: String {
        var parts: [String] = []
        if !publisher.isEmpty { parts.append(publisher) }
        if !host.isEmpty { parts.append(host) }
        if played > 0 { parts.append("\(played) played") }
        switch status {
        case .following: parts.append("Already following")
        case .unavailable(let why): parts.append(why)
        case .new: break
        }
        return parts.joined(separator: " · ")
    }
}

public enum PodcastImportPreview {
    /// The checklist rows, in the file's order: each feed once, shows already followed marked, unmatched shows kept
    /// with the reason (they can't be ticked). `followed` holds `FeedAddress.identity` of every followed feed.
    public static func rows(_ shows: [PodcastImportShow], followed: Set<String>) -> [PodcastImportRow] {
        var out: [PodcastImportRow] = []
        var seen = Set<String>()
        for (n, s) in shows.enumerated() {
            guard var feed = s.feedURL else {
                let title = s.title.isEmpty ? (s.link?.absoluteString ?? "A show") : s.title
                let why = s.problem ?? "No public feed found"
                out.append(PodcastImportRow(id: "unmatched:\(n):\(title)", title: title, feedURL: nil, publisher: s.publisher,
                                            status: .unavailable(why), played: 0, unplayed: 0))
                continue
            }
            if feed.scheme?.lowercased() == "http" { feed = SourceAddress.upgraded(feed) }
            let id = FeedAddress.identity(feed.absoluteString)
            guard seen.insert(id).inserted else { continue }
            let status: PodcastImportRow.Status
            if let retired = RetiredFeed.at(feed.absoluteString) {
                status = .unavailable(retired.localizedDescription)
            } else if FeedAddress.hasCredentials(feed.absoluteString) || !FeedAddress.isWeb(feed) {
                status = .unavailable("Not an address Counterphase can read")
            } else {
                status = followed.contains(id) ? .following : .new
            }
            let title = s.title.isEmpty ? (feed.host(percentEncoded: false) ?? feed.absoluteString) : s.title
            out.append(PodcastImportRow(id: id, title: title, feedURL: feed, publisher: s.publisher, status: status,
                                        played: s.played.count, unplayed: s.unplayed.count))
        }
        return out
    }

    /// One plain line over the checklist.
    public static func summary(_ rows: [PodcastImportRow]) -> String {
        let new = rows.filter(\.isNew).count
        let following = rows.filter { $0.status == .following }.count
        let missing = rows.count - new - following
        var parts = ["\(new) new \(new == 1 ? "show" : "shows")"]
        if following > 0 { parts.append("\(following) already followed") }
        if missing > 0 { parts.append("\(missing) without a public feed") }
        return parts.joined(separator: " · ")
    }
}

extension PodcastImportRow {
    /// `FeedAddress.identity` of every feed already followed.
    public static func followed(in store: CounterphaseStore) -> Set<String> {
        Set(((try? FeedStore(store.db).feeds()) ?? []).map { FeedAddress.identity($0.url.absoluteString) })
    }

    /// Follows each new row as a podcast (allowing its feed's site, as Add does); returns how many were added. One
    /// settings write for every site and one feed transaction for every show, however many there are.
    @discardableResult
    public static func follow(_ rows: [PodcastImportRow], in store: CounterphaseStore, now: Date) -> Int {
        let shows = rows.compactMap { row -> (url: URL, kind: FeedURL.Kind, title: String, label: String)? in
            guard row.isNew, let feed = row.feedURL else { return nil }
            return (feed, .podcast, row.title, "")
        }
        guard !shows.isEmpty else { return 0 }
        let hosts = shows.compactMap { $0.url.host(percentEncoded: false)?.lowercased() }
        do { try FeedStore.allow(hosts: hosts, in: store) } catch { return 0 }
        return (try? FeedStore(store.db).addMany(shows, now: now)) ?? 0
    }

    /// `follow` off the main thread: the import sheet's write (hundreds of shows must not stall the app).
    public static func followInBackground(_ rows: [PodcastImportRow], in store: CounterphaseStore, now: Date) async -> Int {
        await Task.detached(priority: .userInitiated) { follow(rows, in: store, now: now) }.value
    }
}
