// What onboarding holds while it is being filled in: who the owner is (name, addresses, language; filled in silently
// and edited in Settings → You), the cloud key's test, the Connect step's switches, and the Ready step's counts. Values
// only; the flow decides when they are saved.

import Foundation
import CounterphaseCore
import CounterphaseStore

// MARK: - Your accounts

/// "Your accounts": the owner's name, every address and handle that is them, and the language and region macOS is
/// set to. Counterphase asks `isMe` wherever it decides whether something is the owner's: their own mail, who a reply
/// goes to, a greeting, "mentions you" (`RuntimeStore.ownerIdentity`, the knowledge index). Replies and summaries
/// follow each email's language; everything else Counterphase writes uses `language`.
public struct OwnerProfile: Codable, Sendable, Hashable {
    public static let key = "profile.owner"

    public var name: String
    public var addresses: [String]
    /// Social handles in `OwnAccounts`' normal form: "@ada@social.example", "@ada.bsky.social", "x:ada".
    public var handles: [String]
    /// A language tag as macOS gives it: "en-GB", "fr-CH".
    public var language: String
    /// A region code: "GB", "CH".
    public var region: String

    public init(name: String = "", addresses: [String] = [], handles: [String] = [], language: String = "", region: String = "") {
        self.name = name; self.addresses = addresses; self.handles = handles; self.language = language; self.region = region
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        addresses = try c.decodeIfPresent([String].self, forKey: .addresses) ?? []
        handles = try c.decodeIfPresent([String].self, forKey: .handles) ?? []
        language = try c.decodeIfPresent(String.self, forKey: .language) ?? ""
        region = try c.decodeIfPresent(String.self, forKey: .region) ?? ""
    }

    /// Trimmed; addresses lower-cased, only real-looking ones kept; handles in their normal form; no duplicates.
    public var cleaned: OwnerProfile {
        var seen = Set<String>()
        let list = addresses.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { $0.contains("@") && !$0.contains(" ") && seen.insert($0).inserted }
        var seenHandles = Set<String>()
        let normal = handles.compactMap { OwnAccounts.handle($0) }.filter { seenHandles.insert($0).inserted }
        return OwnerProfile(name: name.trimmingCharacters(in: .whitespacesAndNewlines), addresses: Array(list.prefix(20)),
                            handles: Array(normal.prefix(20)), language: language, region: region)
    }

    /// Whether an address or handle (in any form) is the owner's.
    public func isMe(_ s: String) -> Bool { OwnAccounts.isMe(s, addresses: addresses, handles: handles) }

    /// A handle in its normal form, or nil.
    public static func normaliseHandle(_ s: String) -> String? { OwnAccounts.handle(s) }

    /// Adds a handle learnt elsewhere (a Mastodon sign-in, a Bluesky lookup) to the saved profile. True when it was new.
    @discardableResult
    public static func learn(handle: String, in store: CounterphaseStore) -> Bool {
        guard let h = OwnAccounts.handle(handle) else { return false }
        var p = load(from: store) ?? OwnerProfile()
        guard !p.cleaned.handles.contains(h) else { return false }
        p.handles.append(h)
        return (try? p.save(to: store)) != nil
    }

    /// Adds an address or a handle typed into "Add an account…": which it was, or nil when it is neither.
    public mutating func add(_ typed: String) -> OwnAccounts.Kind? {
        guard let (value, kind) = OwnAccounts.classify(typed) else { return nil }
        if kind == .email {
            if !addresses.map({ $0.lowercased() }).contains(value) { addresses.append(value) }
        } else if !handles.contains(value) {
            handles.append(value)
        }
        return kind
    }

    public mutating func remove(_ value: String) {
        addresses.removeAll { $0.lowercased() == value.lowercased() }
        handles.removeAll { $0 == value }
    }

    public static func load(from store: CounterphaseStore) -> OwnerProfile? { try? store.setting(key, as: OwnerProfile.self) }

    /// The first word of the name ("Ada" from "Ada Fernwood"), for the Brief's greeting; nil when there is no name.
    public var firstName: String? {
        name.split(whereSeparator: \.isWhitespace).first.map(String.init)
    }

    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: cleaned) }

    /// "en-GB" → "en": the code Translate and the languages list use.
    public static func baseCode(_ tag: String) -> String {
        tag.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map { $0.lowercased() } ?? ""
    }

    /// The codes of the languages macOS lists, in order, without repeats: ["en-GB", "fr-CH", "en-US"] → ["en", "fr"].
    public static func readingCodes(_ tags: [String]) -> [String] {
        var seen = Set<String>()
        return tags.map(baseCode).filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    /// "English (United Kingdom)", named in the app's own language so the screens read the same everywhere.
    public static func languageName(_ tag: String) -> String {
        guard !tag.isEmpty else { return "Not set" }
        return Locale(identifier: "en_GB").localizedString(forIdentifier: tag.replacingOccurrences(of: "-", with: "_")) ?? tag
    }

    public static func regionName(_ code: String) -> String {
        guard !code.isEmpty else { return "Not set" }
        return Locale(identifier: "en_GB").localizedString(forRegionCode: code) ?? code
    }
}

// MARK: - Models

/// The one question on the Model step: everything on this Mac, or the assistant model in the cloud with your key.
public enum ModelsPlace: String, Sendable, Hashable { case onThisMac, cloud }

/// The pasted key's inline test.
public enum KeyTest: Sendable, Hashable {
    case idle, testing, passed
    /// Why the provider refused it, in plain words.
    case failed(String)
    /// The test failed (offline, say) and the reader chose to use the key anyway.
    case accepted

    public var allowsContinue: Bool { self == .passed || self == .accepted }
}

// MARK: - Connect

/// The switches on Connect. Mail is the only one that needs input.
public struct SourcesDraft: Sendable, Hashable {
    public var mail = true
    public var reminders = true
    public var calendar = true

    public init() {}

    public static let recommended = SourcesDraft()

    /// The same switches as recommended.
    public var isRecommended: Bool { mail && reminders && calendar }
}

// MARK: - First look

/// The Ready step's three counts (and held mail by kind): counts only, from the sorted inbox. No sender, subject or text.
public struct FirstLook: Sendable, Hashable {
    public struct Group: Sendable, Hashable, Identifiable {
        public var category: MailCategory
        public var count: Int
        public var id: String { category.rawValue }

        public var title: String {
            switch category {
            case .newsletter: "Newsletters"
            case .promotion: "Offers"
            case .notification: "Notifications"
            case .receipt: "Receipts"
            case .delivery: "Deliveries"
            case .other: "Everything else"
            }
        }

        /// Why mail of this kind can wait.
        public var why: String {
            switch category {
            case .newsletter: "Sent to many readers. Nobody is waiting on you."
            case .promotion: "Marketing. Nothing to answer."
            case .notification: "Automatic updates from apps and services."
            case .receipt: "Proof of payment. Nothing to do."
            case .delivery: "Parcels are tracked for you in the side panel."
            case .other: "No question, deadline or person waiting."
            }
        }

        public var symbol: String {
            switch category {
            case .newsletter: "newspaper"
            case .promotion: "tag"
            case .notification: "bell"
            case .receipt: "creditcard"
            case .delivery: "shippingbox"
            case .other: "tray"
            }
        }
    }

    public var needsYou = 0
    public var worthReading = 0
    public var held = 0
    /// Held mail by kind, largest first.
    public var groups: [Group] = []

    public init() {}

    public var total: Int { needsYou + worthReading + held }

    public static func make(from items: [MailItem]) -> FirstLook {
        var look = FirstLook()
        var byCategory: [MailCategory: Int] = [:]
        for item in items where item.inbox {
            switch item.lane {
            case .needsYou: look.needsYou += 1
            case .worthReading: look.worthReading += 1
            case .held:
                look.held += 1
                byCategory[item.category, default: 0] += 1
            }
        }
        look.groups = MailCategory.allCases.compactMap { c in byCategory[c].map { Group(category: c, count: $0) } }
            .sorted { $0.count != $1.count ? $0.count > $1.count : $0.category.rawValue < $1.category.rawValue }
        return look
    }
}
