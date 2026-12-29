// How For you learns, beyond the feed list (owner, 4 December 2026): two switches under Settings → Feeds → For you, and
// newsletters read in Mail turned into Feeds signals at half the weight. Everything stays on this Mac; nothing new is
// sent anywhere. Pure where it can be, so the privacy of what is stored is tested.

import Foundation
import CounterphaseCore
import CounterphaseModels

/// Settings → Feeds → For you: "Show something new now and then" and "Learn from newsletters in Mail", both on unless
/// switched off.
public enum FeedLearningSettings {
    public static let exploreKey = "counterphase.feeds.showSomethingNew"
    public static let mailKey = "counterphase.feeds.learnFromMailNewsletters"

    public static func explores(_ defaults: UserDefaults = .standard) -> Bool { defaults.object(forKey: exploreKey) as? Bool ?? true }
    public static func learnsFromMail(_ defaults: UserDefaults = .standard) -> Bool { defaults.object(forKey: mailKey) as? Bool ?? true }
}

/// A newsletter in Mail as a Feeds signal. Only the sender's name (or the feed it matches, or its domain), the kind and
/// the time are kept: never the subject, the body or the address's local part. No mail id either (the item is 0).
public enum MailNewsletterSignals {
    /// Shared sending platforms: many unrelated newsletters send from them, so their domain says nothing about which
    /// feed a mail belongs to.
    static let platforms: Set<String> = [
        "substack.com", "beehiiv.com", "buttondown.email", "buttondown.com", "ghost.io", "mailchimp.com", "mcsv.net",
        "list-manage.com", "convertkit.com", "kit.com", "ck.page", "mailerlite.com", "sendgrid.net", "medium.com",
        "patreon.com", "tinyletter.com", "revue.email", "youtube.com", "feedburner.com", "google.com", "campaign-archive.com",
    ]

    /// A newsletter (by its category, whether it sits in Worth reading or is held back as one). Mail from people and
    /// notes to self never count.
    public static func counts(_ m: MailItem) -> Bool {
        m.category == .newsletter && !m.noteToSelf && m.kind != .people
    }

    /// The registrable domain a feed stands for: its declared site, else its own address. None for newsletters read
    /// from mail on this Mac (they have no site).
    static func domain(of feed: FeedSource) -> String? {
        guard !feed.isLocal else { return nil }
        let host = (feed.site ?? feed.url).host(percentEncoded: false)?.lowercased() ?? ""
        return RegistrableDomain.of(host: host)
    }

    /// The source the signal counts towards: the subscribed feed whose site shares the sender's registrable domain
    /// (only when exactly one feed does, and the domain is not a mail provider or a shared sending platform), else the
    /// sender's display name, else the domain. Nil when there is nothing safe to name.
    public static func source(for m: MailItem, feeds: [FeedSource]) -> String? {
        let domain = RegistrableDomain.of(address: m.addr)
        if let domain, !RegistrableDomain.mailProviders.contains(domain), !platforms.contains(domain) {
            let names = Set(feeds.filter { !$0.muted && Self.domain(of: $0) == domain }.map(\.displayTitle))
            if names.count == 1, let name = names.first, !name.isEmpty { return name }
        }
        // The display name, without anything that looks like an address.
        let words = m.from.split(whereSeparator: \.isWhitespace).filter { !$0.contains("@") && !$0.contains("<") && !$0.contains(">") }
        let name = FeedRelevancePrompt.clean(words.joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: "\"' ")), 60)
        if !name.isEmpty { return name }
        return domain
    }

    /// The signal to keep, or nil when the mail is not a newsletter or names no source. Topics stay empty: mail has no
    /// model topic today.
    public static func signal(_ m: MailItem, kind: FeedSignalKind, feeds: [FeedSource], at now: Date) -> FeedSignal? {
        guard counts(m), let source = source(for: m, feeds: feeds) else { return nil }
        return FeedSignal(ts: Int(now.timeIntervalSince1970), itemID: 0, source: source, topics: [], kind: kind, fromMail: true)
    }
}
