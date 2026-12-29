// Which images in a newsletter or article are worth showing in focus reading, and from where. Pure and offline: it
// reads an <img> element's attributes and returns where the picture lives, or nothing for a tracking pixel, a spacer,
// a logo or icon, or a share button. Nothing here fetches anything.

import Foundation

extension ReaderExtract {
    /// The widest image the reader asks for, in CSS pixels: about twice the reading column, enough for Retina.
    public static let maxImageWidth = 1400
    /// Smaller than this on its longest side (when the markup says) is an icon, a logo or a badge, not a picture.
    static let minImageSide = 64

    /// Hosts that only serve open-tracking pixels.
    static let trackerHosts = ["list-manage.com", "sendgrid.net", "mandrillapp.com", "mailgun.org", "sparkpostmail.com",
                               "doubleclick.net", "google-analytics.com", "pixel.", "beacon.", "tracking.", "email-open",
                               "mailtrack", "emltrk"]
    /// File names of spacers and pixels.
    static let spacerNames: Set<String> = ["blank.gif", "transparent.gif", "transparent.png", "clear.gif", "pixel.gif", "pixel.png",
                                           "shim.gif", "dot.gif", "open.gif", "o.gif", "t.gif", "p.gif"]
    static let spacerParts = ["spacer", "1x1", "beacon"]
    /// Words (in alt text or a file name) that mark a share button or a social badge.
    static let socialWords: Set<String> = ["facebook", "twitter", "linkedin", "instagram", "youtube", "tiktok", "pinterest",
                                           "whatsapp", "mastodon", "bluesky", "rss", "share", "social", "icon", "icons", "badge",
                                           "avatar", "btn", "button"]

    /// The image an <img> stands for, or nil when it should not appear in reading.
    static func image(_ a: [String: String], cids: [String: MailParts.InlineImage]) -> ReaderImage? {
        let decode = { (v: String?) in v.map { HTMLEscape.decode($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? "" }
        let style = (a["style"] ?? "").lowercased().replacingOccurrences(of: " ", with: "")
        let declaredW = pixels(a["width"]) ?? cssPixels("width", in: style)
        let declaredH = pixels(a["height"]) ?? cssPixels("height", in: style)
        let w = declaredW ?? 0, h = declaredH ?? 0
        let alt = collapse(decode(a["alt"]))

        // Pixels and spacers: anything declared two pixels or less on a side.
        if let declaredW, declaredW <= 2 { return nil }
        if let declaredH, declaredH <= 2 { return nil }
        // Icons and logos: small on their longest declared side.
        if max(w, h) > 0 && max(w, h) < minImageSide { return nil }

        // Lazy-loading pages keep the real address in a data- attribute and a placeholder (or nothing) in src.
        var src = decode(a["src"])
        if let lazy = lazySource(a, decode: decode), isPlaceholder(src) { src = lazy }
        var srcset = decode(a["srcset"])
        if srcset.isEmpty || srcset.lowercased().hasPrefix("data:") {
            srcset = lazySrcsetKeys.map { decode(a[$0]) }.first { !$0.isEmpty } ?? ""
        }

        let lower = src.lowercased()
        let resolved: String
        var fallbacks: [String] = []
        if lower.hasPrefix("cid:") {
            let key = String(src.dropFirst(4))
            guard let hit = cids[key.removingPercentEncoding ?? key] ?? cids[key] else { return nil }
            resolved = "data:\(hit.type);base64,\(hit.data.base64EncodedString())"
        } else if lower.hasPrefix("data:") && srcset.isEmpty {
            guard HTMLSanitiser.State.isInlineImage(src) else { return nil }
            resolved = src
        } else {
            // A placeholder `src` is skipped only when the srcset offers the real picture.
            let usable = isPlaceholder(src) && !srcset.isEmpty ? "" : src
            let chosen = bestCandidate(srcset: srcset, src: usable, maxWidth: maxImageWidth) ?? usable
            guard let url = httpsURL(chosen) else { return nil }
            if isTracker(url, declared: w > 0 || h > 0) { return nil }
            resolved = url.absoluteString
            fallbacks = imageFallbacks(chosen: url, src: usable, srcset: srcset)
        }
        if isDecorative(alt: alt, src: resolved.lowercased(), width: w) { return nil }
        return ReaderImage(src: resolved, alt: alt, width: w, height: h, fallbacks: fallbacks)
    }

    /// Attributes lazy-loading scripts keep the real address in, most specific first (WordPress, lazysizes, Jetpack,
    /// a3 Lazy Load, Ghost and Medium themes).
    static let lazySourceKeys = ["data-src", "data-lazy-src", "data-original", "data-lazy", "data-url", "data-hi-res-src",
                                 "data-large-file", "data-orig-file"]
    static let lazySrcsetKeys = ["data-srcset", "data-lazy-srcset", "data-original-set"]

    /// The first lazy-loading address given.
    static func lazySource(_ a: [String: String], decode: (String?) -> String) -> String? {
        for key in lazySourceKeys {
            let v = decode(a[key])
            // The lazy attribute is the real address whatever it is called; only a `data:` stub is skipped.
            if !v.isEmpty, !v.lowercased().hasPrefix("data:") { return v }
        }
        return nil
    }

    /// A `src` that only holds the place of the real picture: empty, a `data:` stub, or a lazy-loading spinner, blank or
    /// placeholder file.
    static func isPlaceholder(_ src: String) -> Bool {
        let s = src.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if s.isEmpty || s.hasPrefix("data:") || s == "#" || s == "about:blank" { return true }
        let name = (URL(string: s)?.lastPathComponent ?? s)
        return ["placeholder", "lazyload", "lazy-load", "spinner", "loading.gif", "loader.gif", "blank.", "grey.gif", "gray.gif",
                "transparent.", "spacer"].contains { name.contains($0) }
    }

    /// Other addresses for the same picture, tried in turn when the first is slow or fails: the original file behind
    /// a WordPress image CDN (Jetpack's i0.wp.com resizes new uploads slowly, sometimes not at all), the plain `src`,
    /// then the next `srcset` candidates that fit. At most three, https only, never the chosen one again.
    public static func imageFallbacks(chosen: URL, src: String, srcset: String) -> [String] {
        var out: [String] = []
        func add(_ s: String?) {
            guard let s, let u = httpsURL(s), u.absoluteString != chosen.absoluteString, !out.contains(u.absoluteString),
                  !isTracker(u, declared: true) else { return }
            out.append(u.absoluteString)
        }
        add(imageCDNOrigin(chosen)?.absoluteString)
        add(src)
        let fitting = srcsetCandidates(srcset).filter { ($0.width ?? 0) <= maxImageWidth }
            .sorted { ($0.width ?? Int(($0.density ?? 1) * 1000)) > ($1.width ?? Int(($1.density ?? 1) * 1000)) }
        for c in fitting { add(c.url) }
        return Array(out.prefix(3))
    }

    /// The file a WordPress image CDN serves resized (`https://i0.wp.com/example.com/wp-content/a.png?w=1380` →
    /// `https://example.com/wp-content/a.png`); nil for any other address.
    public static func imageCDNOrigin(_ url: URL) -> URL? {
        guard let host = url.host?.lowercased(), host.range(of: #"^i[0-3]\.wp\.com$"#, options: .regularExpression) != nil else { return nil }
        let parts = url.path.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: true)
        guard parts.count == 2, parts[0].contains("."), !parts[0].hasSuffix("wp.com") else { return nil }
        return URL(string: "https://\(parts[0])/\(parts[1])")
    }

    /// One `srcset` entry: its address and its width (`600w`) or density (`2x`; 1 when neither is given).
    public struct SrcsetCandidate: Sendable, Equatable {
        public var url: String
        public var width: Int?
        public var density: Double?
    }

    /// The candidates in a `srcset`, read the way browsers do: an address runs to the next space, so commas inside it
    /// stay (Substack's `…/fetch/w_424,c_limit,f_webp/…`); descriptors run to the next comma.
    public static func srcsetCandidates(_ srcset: String) -> [SrcsetCandidate] {
        var out: [SrcsetCandidate] = []
        let chars = Array(srcset)
        var i = 0
        while i < chars.count {
            while i < chars.count, chars[i].isWhitespace || chars[i] == "," { i += 1 }
            guard i < chars.count else { break }
            var url = ""
            while i < chars.count, !chars[i].isWhitespace { url.append(chars[i]); i += 1 }
            var descriptor = ""
            if url.hasSuffix(",") {
                while url.hasSuffix(",") { url.removeLast() }
            } else {
                var depth = 0
                while i < chars.count {
                    let c = chars[i]
                    if c == "(" { depth += 1 } else if c == ")" { depth = max(0, depth - 1) }
                    if c == ",", depth == 0 { i += 1; break }
                    descriptor.append(c); i += 1
                }
            }
            guard !url.isEmpty, !url.lowercased().hasPrefix("data:") else { continue }
            var c = SrcsetCandidate(url: url)
            let d = descriptor.trimmingCharacters(in: .whitespaces).lowercased().split(separator: " ").first.map(String.init) ?? ""
            if d.isEmpty { c.density = 1 }
            else if d.hasSuffix("w"), let w = Int(d.dropLast()), w > 0 { c.width = w }
            else if d.hasSuffix("x"), let x = Double(d.dropLast()), x > 0 { c.density = x }
            else { continue }
            out.append(c)
        }
        return out
    }

    /// The `srcset` candidate to fetch: the widest no wider than `maxWidth` (or the densest up to 2x); the smallest when
    /// every candidate is larger; `src` counts as 1x. Nil when there is nothing to choose from.
    public static func bestCandidate(srcset: String, src: String, maxWidth: Int) -> String? {
        let candidates = srcsetCandidates(srcset)
        let widths = candidates.filter { $0.width != nil }
        if !widths.isEmpty {
            let fitting = widths.filter { $0.width! <= maxWidth }
            return (fitting.max { $0.width! < $1.width! } ?? widths.min { $0.width! < $1.width! })?.url
        }
        var densities = candidates.filter { $0.density != nil }
        if !src.isEmpty, !densities.contains(where: { $0.density == 1 }) { densities.append(SrcsetCandidate(url: src, density: 1)) }
        guard !densities.isEmpty else { return src.isEmpty ? nil : src }
        let fitting = densities.filter { $0.density! <= 2 }
        return (fitting.max { $0.density! < $1.density! } ?? densities.min { $0.density! < $1.density! })?.url
    }

    /// `https:` only: `http:` and protocol-relative addresses are upgraded; anything else (file:, javascript:, a relative
    /// path with no page to resolve against) is refused.
    static func httpsURL(_ s: String) -> URL? {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasPrefix("//") { t = "https:" + t }
        else if t.lowercased().hasPrefix("http://") { t = "https://" + t.dropFirst(7) }
        guard t.lowercased().hasPrefix("https://"), let url = URL(string: t), let host = url.host, host.contains(".") else { return nil }
        return url
    }

    static func isTracker(_ url: URL, declared: Bool) -> Bool {
        let host = url.host?.lowercased() ?? ""
        let path = url.path.lowercased()
        let name = url.lastPathComponent.lowercased()
        if spacerNames.contains(name) || spacerParts.contains(where: { name.contains($0) }) { return true }
        if trackerHosts.contains(where: { host.contains($0) }) { return true }
        // An image with no declared size whose address looks like an open beacon.
        if !declared, ["/open", "/track", "/pixel", "/beacon", "/wf/open", "/e/o/"].contains(where: { path.contains($0) }) { return true }
        return false
    }

    static func isDecorative(alt: String, src: String, width: Int) -> Bool {
        func tokens(_ s: String) -> Set<String> { Set(s.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)) }
        let file = src.hasPrefix("data:") ? "" : (URL(string: src)?.lastPathComponent ?? "")
        let altTokens = tokens(alt), fileTokens = tokens(file)
        // A logo is never the reading, however wide its masthead.
        if altTokens.contains("logo") || fileTokens.contains("logo") { return true }
        if width >= 300 { return false }
        let lower = alt.lowercased()
        if ["share on", "follow us", "app store", "google play"].contains(where: { lower.contains($0) }) { return true }
        if alt.count <= 40, !altTokens.isDisjoint(with: socialWords) { return true }
        return !fileTokens.isDisjoint(with: socialWords)
    }

    /// A plain number of pixels (`600`, `600px`); nil when absent or anything else (`100%`, `auto`).
    static func pixels(_ v: String?) -> Int? {
        guard var s = v?.trimmingCharacters(in: .whitespaces).lowercased(), !s.isEmpty else { return nil }
        if s.hasSuffix("px") { s = String(s.dropLast(2)).trimmingCharacters(in: .whitespaces) }
        if let dot = s.firstIndex(of: ".") { s = String(s[..<dot]) }
        guard (1...5).contains(s.count), s.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return Int(s)
    }

    /// `width:600px` in an inline (lower-cased, unspaced) style; not `max-width`.
    static func cssPixels(_ name: String, in style: String) -> Int? {
        guard let r = style.range(of: "(^|;)\(name):", options: .regularExpression) else { return nil }
        return pixels(String(style[r.upperBound...].prefix { $0 != ";" }))
    }
}
