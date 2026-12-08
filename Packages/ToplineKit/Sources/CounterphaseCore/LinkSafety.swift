// Link checks shared by the mail sanitiser (CounterphaseMail), the smart actions' link list (CounterphaseModels) and
// the readers' click policy (CounterphaseUI). Offline only: nothing is resolved or fetched, redirects are never followed.

import Foundation

public enum LinkSafety {
    /// A URL that is https, has a plain ASCII host name (no punycode, no IP literal) and no user info. Nil otherwise.
    public static func safeURL(_ href: String) -> URL? {
        guard let comps = URLComponents(string: href), comps.scheme?.lowercased() == "https",
              comps.user == nil, comps.password == nil,
              let host = comps.host?.lowercased(), !host.isEmpty else { return nil }
        guard isPlainHost(host) else { return nil }
        return comps.url
    }

    /// Letters, digits, hyphens and dots only; at least one dot; no `xn--` label; not an IP address.
    public static func isPlainHost(_ host: String) -> Bool {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, labels.allSatisfy({ !$0.isEmpty }) else { return false }
        for label in labels {
            if label.hasPrefix("xn--") { return false }
            guard label.unicodeScalars.allSatisfy({ ($0.value >= 97 && $0.value <= 122) || ($0.value >= 48 && $0.value <= 57) || $0 == "-" })
            else { return false }
        }
        if labels.allSatisfy({ $0.allSatisfy(\.isNumber) }) { return false }   // 192.0.2.1
        return !(labels.last!.allSatisfy(\.isNumber))
    }

    public static let destinationParams = ["url", "u", "target", "redirect", "redirect_url", "redirect_uri", "dest", "destination", "link",
                                           "to", "goto", "r", "q", "out"]

    /// The destination written in a redirect's query string, when it is itself a safe https URL. Never fetched.
    public static func unwrap(_ url: URL) -> URL? {
        guard let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        for name in destinationParams {
            guard let value = items.first(where: { $0.name.lowercased() == name })?.value else { continue }
            var v = value
            // Some redirectors encode twice.
            if !v.lowercased().hasPrefix("https://"), let once = v.removingPercentEncoding { v = once }
            if v.lowercased().hasPrefix("https://"), let inner = safeURL(v), inner.host != url.host { return inner }
        }
        return nil
    }

    /// A link a reader may make clickable: http or https, a host, no user info, at most 2,048 characters. The URL as
    /// written (normalised by URLComponents), or nil.
    public static func clickable(_ href: String) -> URL? {
        let h = href.trimmingCharacters(in: .whitespacesAndNewlines)
        guard h.utf8.count <= 2048, let comps = URLComponents(string: h),
              let scheme = comps.scheme?.lowercased(), scheme == "https" || scheme == "http",
              comps.user == nil, comps.password == nil,
              let host = comps.host, !host.isEmpty, let url = comps.url else { return nil }
        return url
    }

    /// The host a reader shows on hover: the unwrapped destination's when the link is a readable redirect, without
    /// `www.`.
    public static func hoverHost(_ url: URL) -> String? {
        let target = unwrap(url) ?? url
        guard let host = target.host(percentEncoded: false)?.lowercased(), !host.isEmpty else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}
