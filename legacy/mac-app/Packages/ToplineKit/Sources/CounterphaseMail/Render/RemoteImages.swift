// Remote images in mail: whether they load, and how the reader's web view asks for them without touching the network.
//
// Settings → Mail → Remote images: "Load automatically" (the default) or "Ask first", plus senders whose images always
// load. When they load, the sanitiser rewrites each picture's address to the private `counterphase-image:` scheme
// (https only; tracking pixels, spacers and known open-tracking hosts are left out). The reader's scheme handler then
// fetches the bytes through the same ephemeral, cookie-free, referrer-free, size-capped session focus reading uses,
// and hands WebKit only bytes that decode as a raster image. The web view itself still reaches nothing.

import Foundation

public enum RemoteImageMode: String, Codable, Sendable, CaseIterable {
    /// Pictures load when the mail opens.
    case load
    /// Pictures stay hidden until "Load" (this mail) or "Always for this sender".
    case ask

    public var label: String {
        switch self {
        case .load: "Load automatically"
        case .ask: "Ask first"
        }
    }
}

/// The mode and the senders whose images always load, as one decision per mail.
public struct RemoteImagePolicy: Sendable, Equatable {
    public var mode: RemoteImageMode
    /// Lower-cased addresses.
    public var senders: Set<String>

    public init(mode: RemoteImageMode = .ask, senders: some Sequence<String> = [String]()) {
        self.mode = mode
        self.senders = Set(senders.map(RemoteImages.senderKey).filter { !$0.isEmpty })
    }

    /// True when this sender's images load without asking.
    public func loads(sender: String) -> Bool {
        mode == .load || senders.contains(RemoteImages.senderKey(sender))
    }
}

public enum RemoteImages {
    /// The scheme the reader's web view loads pictures from. Its handler fetches only `https:` and only images.
    public static let scheme = "counterphase-image"
    /// More pictures than this in one mail are left out.
    public static let maxPerMessage = 150

    /// The key a sender is remembered by: the address, trimmed and lower-cased.
    public static func senderKey(_ address: String) -> String {
        address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// `https://host/path?q` → `counterphase-image://host/path?q` (the fragment dropped).
    public static func proxied(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == "https", var c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        c.fragment = nil
        c.scheme = scheme
        return c.string
    }

    /// The `https:` address behind a `counterphase-image:` one; nil for anything else.
    public static func original(_ url: URL) -> URL? {
        guard url.scheme?.lowercased() == scheme, var c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let host = c.host, host.contains(".") else { return nil }
        c.scheme = "https"
        c.user = nil
        c.password = nil
        return c.url
    }

    /// The reader's Content-Security-Policy: inline styles and data: images always; the image scheme only when remote
    /// images load. Nothing else, ever.
    public static func contentSecurityPolicy(remoteImages: Bool) -> String {
        "default-src 'none'; img-src data:\(remoteImages ? " \(scheme):" : ""); style-src 'unsafe-inline'; font-src 'none'; "
            + "media-src 'none'; script-src 'none'; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'"
    }

    /// Where an `<img>` loads from in the reader, or nil when it should not load at all: not https (after upgrading
    /// http: and protocol-relative addresses), a pixel or spacer (declared 2 px or less on a side), or a known
    /// open-tracking address. Picks the best `srcset` candidate for the reading column.
    static func source(_ raw: [String: String]) -> URL? {
        let style = (raw["style"] ?? "").lowercased().replacingOccurrences(of: " ", with: "")
        let w = ReaderExtract.pixels(raw["width"]) ?? ReaderExtract.cssPixels("width", in: style)
        let h = ReaderExtract.pixels(raw["height"]) ?? ReaderExtract.cssPixels("height", in: style)
        if isPixel(width: w, height: h) { return nil }
        let decode = { (v: String?) in v.map { HTMLEscape.decode($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? "" }
        let src = decode(raw["src"])
        let chosen = ReaderExtract.bestCandidate(srcset: decode(raw["srcset"]), src: src, maxWidth: ReaderExtract.maxImageWidth) ?? src
        guard let url = ReaderExtract.httpsURL(chosen), !ReaderExtract.isTracker(url, declared: w != nil || h != nil) else { return nil }
        return url
    }

    /// A tracking pixel or spacer: declared two pixels or less on either side.
    public static func isPixel(width: Int?, height: Int?) -> Bool {
        (width.map { $0 <= 2 } ?? false) || (height.map { $0 <= 2 } ?? false)
    }
}
