// "Show the post here" (7 December 2026): X's official oEmbed endpoint (X for Websites, publish.twitter.com/oembed,
// no key) returns the exact post text inside X's own blockquote markup. Counterphase asks for it only when the reader
// clicks, once per post, with `omit_script=true` (X's widget script is never loaded) and `dnt=true`, and reads the
// blockquote's text natively: no web view, no remote content, nothing kept after the reader closes. This is the only
// way to see a post's real words without the X API (Marc, 7 December: no X API, ever; no syndication endpoint, no
// mirrors, no scraping).
//
// Everything in the answer is untrusted third-party text: sanitised, cut to a fixed length, links never followed.

import Foundation

public enum XEmbed {
    public static let host = "publish.twitter.com"
    public static let endpoint = URL(string: "https://publish.twitter.com/oembed")!
    /// The answer is a few kilobytes; anything far bigger is not what was asked for.
    public static let maxBytes = 256 * 1024
    public static let maxText = 4000

    /// The exact post as X's embed gives it.
    public struct Post: Sendable, Hashable {
        /// The post's text, verbatim apart from markup (links show as their visible text).
        public var text: String
        /// "Name (@handle)" from the blockquote's last line, when present.
        public var byline: String
        /// The date as X wrote it ("December 6, 2026").
        public var date: String
        public init(text: String, byline: String = "", date: String = "") { self.text = text; self.byline = byline; self.date = date }
    }

    /// The oEmbed request for one post: only x.com post addresses (a citation-checked `XPost.url`), always without
    /// X's script and with tracking off. Nil for anything else.
    public static func request(for post: URL) -> URL? {
        guard let id = GrokLinks.statusID(post) else { return nil }
        let handle = post.pathComponents.dropFirst().first.flatMap { $0 == "i" || !GrokHandles.isValid($0) ? nil : $0 } ?? "i"
        var c = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
        c.queryItems = [
            URLQueryItem(name: "url", value: "https://twitter.com/\(handle)/status/\(id)"),
            URLQueryItem(name: "omit_script", value: "true"),
            URLQueryItem(name: "dnt", value: "true"),
            URLQueryItem(name: "hide_thread", value: "true"),
            URLQueryItem(name: "lang", value: "en"),
        ]
        return c.url
    }

    /// Reads the post out of the oEmbed JSON's `html` blockquote. Nil when it is not the expected shape.
    public static func parse(_ data: Data) -> Post? {
        guard data.count <= maxBytes, let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let html = o["html"] as? String, html.range(of: "<blockquote", options: .caseInsensitive) != nil else { return nil }
        guard let p = first(#"(?is)<p\b[^>]*>(.*?)</p>"#, in: html) else { return nil }
        let text = UntrustedText.block(decode(strip(p.replacingOccurrences(of: #"(?i)<br\s*/?>"#, with: "\n", options: .regularExpression))),
                                       max: maxText)
        guard !text.isEmpty else { return nil }
        // After the paragraph: "&mdash; Name (@handle) <a href=…>December 6, 2026</a>".
        var byline = "", date = ""
        if let tail = first(#"(?is)</p>(.*?)</blockquote>"#, in: html) {
            date = UntrustedText.line(decode(strip(first(#"(?is)<a\b[^>]*>([^<]*)</a>\s*$"#, in: tail.trimmingCharacters(in: .whitespacesAndNewlines)) ?? "")), max: 40)
            let who = tail.replacingOccurrences(of: #"(?is)<a\b[^>]*>[^<]*</a>\s*$"#, with: "", options: .regularExpression)
            byline = UntrustedText.line(decode(strip(who)).trimmingCharacters(in: CharacterSet(charactersIn: " —-\u{2014}")), max: 80)
        }
        if byline.isEmpty, let name = o["author_name"] as? String { byline = UntrustedText.line(name, max: 80) }
        return Post(text: text, byline: byline, date: date)
    }

    static func first(_ pattern: String, in s: String) -> String? {
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)), m.numberOfRanges > 1,
              let r = Range(m.range(at: 1), in: s) else { return nil }
        return String(s[r])
    }

    static func strip(_ s: String) -> String { UntrustedText.stripHTMLTags(s) }

    /// HTML character references: the named ones X's markup uses, and numeric ones.
    static func decode(_ s: String) -> String {
        guard s.contains("&") else { return s }
        let named = ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "#39": "'", "nbsp": " ", "mdash": "\u{2014}",
                     "ndash": "\u{2013}", "hellip": "\u{2026}", "rsquo": "\u{2019}", "lsquo": "\u{2018}", "rdquo": "\u{201D}", "ldquo": "\u{201C}"]
        var out = ""
        var i = s.startIndex
        while i < s.endIndex {
            if s[i] == "&", let semi = s[i...].prefix(12).firstIndex(of: ";") {
                let name = String(s[s.index(after: i)..<semi])
                var rep: String?
                if let n = named[name] { rep = n }
                else if name.hasPrefix("#x") || name.hasPrefix("#X"), let v = UInt32(name.dropFirst(2), radix: 16), let u = Unicode.Scalar(v) { rep = String(u) }
                else if name.hasPrefix("#"), let v = UInt32(name.dropFirst()), let u = Unicode.Scalar(v) { rep = String(u) }
                if let rep { out += rep; i = s.index(after: semi); continue }
            }
            out.append(s[i])
            i = s.index(after: i)
        }
        return out
    }
}
