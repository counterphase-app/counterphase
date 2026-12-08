// R3-D Topics and alerts (built in): a topic is a news search feed (Google News RSS, or Bing News RSS) or a Google
// Alerts feed the reader pasted. Each one is an ordinary feed row (kind `topic`, digest by default) so the anti-noise
// filters apply; because several topics and sources report the same story, their items are reshaped here before they
// are stored: the publisher moves from the title to the creator and redirect links are unwrapped, so the existing
// de-duplication (canonical link, then title similarity) finds the overlaps.

import Foundation
import CounterphaseConfig

public enum TopicProvider: String, Sendable, CaseIterable, Hashable {
    case googleNews, bingNews

    public var title: String {
        switch self {
        case .googleNews: "Google News"
        case .bingNews: "Bing News"
        }
    }

    public var host: String {
        switch self {
        case .googleNews: "news.google.com"
        case .bingNews: "www.bing.com"
        }
    }

    public var company: String { self == .googleNews ? "Google" : "Microsoft" }
}

/// The language and region news searches use: the first of your languages (Settings → You), and this Mac's region.
public struct NewsLocale: Sendable, Hashable {
    public var language: String
    public var region: String

    public init(language: String, region: String) {
        self.language = language.lowercased()
        self.region = region.uppercased()
    }

    public static func resolve(languages: [String], locale: Locale = .current) -> NewsLocale {
        let lang = languages.first { !$0.isEmpty }?.lowercased().split(separator: "-").first.map(String.init)
            ?? locale.language.languageCode?.identifier ?? "en"
        let region = locale.region?.identifier ?? (lang == "en" ? "GB" : lang.uppercased())
        return NewsLocale(language: lang, region: region.count == 2 ? region : "GB")
    }

    /// Google's `hl`: a regional variant for the languages Google News splits by region, the bare language otherwise.
    var googleHL: String { ["en", "pt", "zh", "es"].contains(language) ? "\(language)-\(region)" : language }

    public var description: String {
        let l = Locale(identifier: "en_GB")
        return "\(l.localizedString(forLanguageCode: language) ?? language) · \(l.localizedString(forRegionCode: region) ?? region)"
    }
}

public enum TopicFeed {
    /// Only unreserved characters are left as they are; everything else (quotes, &, +, :, spaces) is percent-encoded
    /// so operators such as `"exact phrase"`, `site:` or `when:7d` reach the search intact.
    static let queryAllowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")

    public static func cleanQuery(_ q: String) -> String {
        q.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ")
    }

    /// The search feed for a topic, or nil when the query is empty or too long.
    public static func url(query: String, provider: TopicProvider, locale: NewsLocale) -> URL? {
        let q = cleanQuery(query)
        guard !q.isEmpty, q.count <= 200, let enc = q.addingPercentEncoding(withAllowedCharacters: queryAllowed) else { return nil }
        switch provider {
        case .googleNews:
            let ceid = "\(locale.region):\(locale.language == "en" ? "en" : locale.googleHL)"
            return URL(string: "https://news.google.com/rss/search?q=\(enc)&hl=\(locale.googleHL)&gl=\(locale.region)&ceid=\(ceid)")
        case .bingNews:
            return URL(string: "https://www.bing.com/news/search?q=\(enc)&format=rss&setlang=\(locale.language)&cc=\(locale.region)")
        }
    }

    /// A Google Alerts feed address (`google.com/alerts/feeds/<user>/<alert>`), normalised to https.
    public static func googleAlert(_ input: String) -> URL? {
        let s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let withScheme = s.contains("://") ? s : "https://" + s
        guard let url = URL(string: withScheme), let host = url.host(percentEncoded: false)?.lowercased(),
              host == "www.google.com" || host == "google.com" else { return nil }
        let parts = url.path(percentEncoded: false).split(separator: "/")
        guard parts.count == 4, parts[0] == "alerts", parts[1] == "feeds", parts[2].allSatisfy(\.isNumber), parts[3].allSatisfy(\.isNumber) else { return nil }
        return URL(string: "https://www.google.com/alerts/feeds/\(parts[2])/\(parts[3])")
    }

    public static func isTopic(_ url: URL) -> Bool {
        let host = url.host(percentEncoded: false)?.lowercased() ?? ""
        let path = url.path(percentEncoded: false)
        if host == "news.google.com", path.hasPrefix("/rss/search") { return true }
        if host == "www.bing.com" || host == "bing.com", path.hasPrefix("/news/search"),
           URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "format" && $0.value?.lowercased() == "rss" }) == true {
            return true
        }
        return googleAlert(url.absoluteString) != nil
    }

    /// The words searched for, to name the topic.
    public static func query(of url: URL) -> String? {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value
    }

    /// The real article behind a Bing or Google redirect link (`…apiclick.aspx?url=…`, `google.com/url?url=…`).
    public static func unwrap(_ link: String) -> String {
        guard let c = URLComponents(string: link), let host = c.host?.lowercased() else { return link }
        let redirect = (host.hasSuffix("bing.com") && c.path.lowercased().contains("apiclick")) || (host.hasSuffix("google.com") && c.path == "/url")
        guard redirect, let target = c.queryItems?.first(where: { $0.name == "url" || $0.name == "q" })?.value,
              let u = URL(string: target), FeedAddress.isWeb(u) else { return link }
        return u.absoluteString
    }

    /// Items as Out there wants them: "Headline - Publisher" split into the title and the creator, redirect links
    /// unwrapped, Google's repeated headline-and-publisher description dropped. The feed's own title is cleared so
    /// the topic keeps the name the reader gave it.
    public static func shape(_ feed: ParsedFeed, keepTitle: Bool = false) -> ParsedFeed {
        let entries = feed.entries.map { e -> FeedEntry in
            var e = e
            if let link = e.link { e.link = unwrap(link) }
            if let r = e.title.range(of: " - ", options: .backwards) {
                let publisher = e.title[r.upperBound...].trimmingCharacters(in: .whitespaces)
                if !publisher.isEmpty, publisher.count <= 60, e.title.distance(from: e.title.startIndex, to: r.lowerBound) >= 12 {
                    e.title = String(e.title[..<r.lowerBound]).trimmingCharacters(in: .whitespaces)
                    e.author = publisher
                    if e.text.hasPrefix(e.title) { e.text = "" }
                }
            }
            if e.author == nil, let link = e.link, var host = URL(string: link)?.host(percentEncoded: false)?.lowercased() {
                if host.hasPrefix("www.") { host.removeFirst(4) }
                e.author = host
            }
            return e
        }
        let title = keepTitle ? feed.title.replacingOccurrences(of: "Google Alert - ", with: "Alert: ") : ""
        return ParsedFeed(title: title, link: feed.link, entries: entries)
    }

    public static func disclosure(_ provider: TopicProvider) -> String {
        "The words of each topic you follow go to \(provider.company) (\(provider.host)), which returns matching headlines about every half hour. \(provider.company) may keep the searches; nothing else about you or your mail is sent."
    }

    public static let alertsDisclosure = "Counterphase fetches your Google Alerts feeds from www.google.com about every half hour. Only the feed's address is requested; the alert itself lives in your Google account."

    /// How to turn an alert into a feed, for the ⓘ beside the field.
    public static let alertsHelp = "On google.com/alerts, sign in, create the alert, open Show options and set Deliver to: RSS feed. Then right-click the orange feed icon beside the alert and copy its address."
}
