// Share (Marc, 3 December 2026): "share to laura" puts the right address on the To line, and never a guess.
//
// A name is looked up in a fixed order and the first source that knows it decides:
//   1. favourite people (Settings → You → Favourite people): name, first name, nickname or alias;
//   2. the Mac's Contacts, only once the system permission was granted (the live lookup is in the runtime);
//   3. people the owner has corresponded with (senders and Sent recipients in the store; never mailing lists).
// One match is resolved. Several matches in that source are ambiguous and the sheet shows a picker. None anywhere is
// "not found". A typed address is taken as it is. The owner's own addresses are never offered.
//
// Nothing here reads Contacts, the store or the network: the sources are passed in.

import Foundation

// MARK: - Favourite people

/// Someone who matters to the owner: a friend, family member, coworker, author or creator. Kept in the store
/// (`favourite_person`); not secret, so not in the Keychain. When `prioritise` is on, their mail and feed posts are
/// always prioritised; when `address` is set, Share… finds them first.
public struct FavouritePerson: Codable, Sendable, Hashable, Identifiable {
    /// The row id; 0 before it is saved.
    public var id: Int64
    public var name: String
    /// Nicknames and other names: "Lau", "my sister".
    public var aliases: [String]
    /// Optional email address (needed for Share… and exact mail-address matching; leave blank for authors/creators).
    public var address: String
    /// An optional line about who they are ("my sister, likes long reads"); the note model may use it.
    public var note: String
    /// Always prioritise their mail and feed posts (on by default).
    public var prioritise: Bool

    public init(id: Int64 = 0, name: String, aliases: [String] = [], address: String = "", note: String = "", prioritise: Bool = true) {
        self.id = id; self.name = name; self.aliases = aliases; self.address = address; self.note = note; self.prioritise = prioritise
    }

    /// Trimmed; the address lower-cased; aliases without blanks or duplicates (case-insensitive).
    public var cleaned: FavouritePerson {
        var seen = Set<String>()
        let list = aliases.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert(NameMatch.fold($0)).inserted }
        return FavouritePerson(id: id, name: name.trimmingCharacters(in: .whitespacesAndNewlines), aliases: list,
                               address: address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                               note: note.trimmingCharacters(in: .whitespacesAndNewlines),
                               prioritise: prioritise)
    }

    /// A name, and either no email address or a real-looking one.
    public var isValid: Bool {
        let c = cleaned
        return !c.name.isEmpty && (c.address.isEmpty || ShareAddress.isAddress(c.address))
    }

    public func matches(_ query: String) -> Bool {
        NameMatch.matches(query, name: name, aliases: aliases) || (!address.isEmpty && NameMatch.fold(query) == address.lowercased())
    }

    public var candidate: ShareCandidate { ShareCandidate(name: name, address: address.lowercased(), origin: .favourite, note: note) }
}

// MARK: - Candidates

/// One person an address could belong to, and where it was found.
public struct ShareCandidate: Sendable, Hashable, Identifiable {
    public enum Origin: String, Sendable, Hashable {
        case typed, favourite, contacts, correspondent

        /// The hover line for a chip.
        public var label: String {
            switch self {
            case .typed: "Typed address"
            case .favourite: "A favourite"
            case .contacts: "From Contacts"
            case .correspondent: "You have written to each other"
            }
        }
    }

    public var name: String
    public var address: String
    public var origin: Origin
    /// The favourite's relationship note; "" otherwise.
    public var note: String
    /// Contacts' label for the address ("home", "work") or how often you corresponded; shown in the picker.
    public var detail: String

    public init(name: String, address: String, origin: Origin, note: String = "", detail: String = "") {
        self.name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        self.address = address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        self.origin = origin; self.note = note; self.detail = detail
    }

    public var id: String { address }

    /// "Sam Reader · sam@example.test", or the address alone. The exact address is always shown.
    public var display: String { name.isEmpty || name.lowercased() == address ? address : name + " · " + address }

    /// The first name for the note ("Sam"), or nil.
    public var firstName: String? {
        guard !name.isEmpty, !name.contains("@") else { return nil }
        return name.split(separator: " ").first.map(String.init)
    }
}

/// What one name or address on the To line resolved to.
public enum ShareResolution: Sendable, Hashable {
    case resolved(ShareCandidate)
    /// Several people match in the first source that knows the name: the reader picks one.
    case ambiguous(query: String, [ShareCandidate])
    case notFound(query: String)

    public var candidate: ShareCandidate? { if case .resolved(let c) = self { c } else { nil } }
}

/// The Mac's Contacts. The live one returns nothing until the reader granted access.
public protocol ShareContactsLookup: Sendable {
    func people(matching name: String) async -> [ShareCandidate]
}

/// People the owner has corresponded with, most frequent first.
public protocol ShareCorrespondentLookup: Sendable {
    func people(matching name: String) async -> [ShareCandidate]
}

public struct RecipientResolver: Sendable {
    public var favourites: [FavouritePerson]
    public var contacts: (any ShareContactsLookup)?
    public var correspondents: (any ShareCorrespondentLookup)?
    /// The owner's own addresses: never offered as a recipient.
    public var isMe: @Sendable (String) -> Bool

    public init(favourites: [FavouritePerson], contacts: (any ShareContactsLookup)? = nil,
                correspondents: (any ShareCorrespondentLookup)? = nil, isMe: @escaping @Sendable (String) -> Bool = { _ in false }) {
        self.favourites = favourites; self.contacts = contacts; self.correspondents = correspondents; self.isMe = isMe
    }

    /// One name or address. Favourites first, then Contacts, then correspondents; the first source with any match decides.
    public func resolve(_ raw: String) async -> ShareResolution {
        let query = raw.trimmingCharacters(in: CharacterSet(charactersIn: " \t\n<>,;\"'"))
        guard !query.isEmpty else { return .notFound(query: raw) }
        if ShareAddress.isAddress(query) {
            let address = query.lowercased()
            if let f = favourites.first(where: { $0.address.lowercased() == address }) { return .resolved(f.candidate) }
            return .resolved(ShareCandidate(name: "", address: address, origin: .typed))
        }
        guard NameMatch.fold(query).count >= 2 else { return .notFound(query: query) }

        let fav = unique(favourites.filter { !$0.address.isEmpty && $0.matches(query) }.map(\.candidate))
        if let r = decide(query, fav) { return r }
        if let contacts {
            let found = unique(await contacts.people(matching: query).filter { NameMatch.matches(query, name: $0.name, aliases: []) })
            if let r = decide(query, found) { return r }
        }
        if let correspondents {
            let found = unique(await correspondents.people(matching: query).filter {
                NameMatch.matches(query, name: $0.name, aliases: []) || NameMatch.matchesLocalPart(query, address: $0.address)
            })
            if let r = decide(query, found) { return r }
        }
        return .notFound(query: query)
    }

    /// Several names in order. The same person twice is kept once.
    public func resolve(all names: [String]) async -> [ShareResolution] {
        var out: [ShareResolution] = []
        var seen = Set<String>()
        for n in names {
            let r = await resolve(n)
            if let c = r.candidate, !seen.insert(c.address).inserted { continue }
            out.append(r)
        }
        return out
    }

    private func decide(_ query: String, _ list: [ShareCandidate]) -> ShareResolution? {
        switch list.count {
        case 0: nil
        case 1: .resolved(list[0])
        default: .ambiguous(query: query, list)
        }
    }

    /// Valid addresses only, never the owner's, each address once (first wins).
    private func unique(_ list: [ShareCandidate]) -> [ShareCandidate] {
        var seen = Set<String>()
        return list.filter { ShareAddress.isAddress($0.address) && !isMe($0.address) && seen.insert($0.address).inserted }
    }
}

// MARK: - Matching

public enum NameMatch {
    /// Lower case, no accents, single spaces.
    public static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    /// The query is the whole name, an alias, or the name's leading words ("Sam", "Sam Reader"), or its last word
    /// ("Reader"). Never a part of a word: "Al" does not find "Alex".
    public static func matches(_ query: String, name: String, aliases: [String]) -> Bool {
        let q = fold(query)
        guard !q.isEmpty else { return false }
        if aliases.contains(where: { fold($0) == q }) { return true }
        let words = fold(name).split(separator: " ").map(String.init)
        guard !words.isEmpty else { return false }
        let qWords = q.split(separator: " ").map(String.init)
        if Array(words.prefix(qWords.count)) == qWords { return true }
        return qWords.count == 1 && words.count > 1 && words.last == q
    }

    /// "sam" finds "sam.reader@…" and "sam_reader@…" (for correspondents known only by address).
    public static func matchesLocalPart(_ query: String, address: String) -> Bool {
        let q = fold(query)
        guard let local = address.lowercased().split(separator: "@").first, !q.contains(" ") else { return false }
        return local.split(whereSeparator: { $0 == "." || $0 == "_" || $0 == "-" || $0 == "+" }).first.map(String.init) == q
    }
}

public enum ShareAddress {
    /// The same rule the submitter enforces, so a resolved address can always be sent to.
    public static func isAddress(_ s: String) -> Bool {
        s.utf8.count <= 254 && s.wholeMatch(of: /[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/) != nil
    }
}
