// Telegram public channels use their own preview, pace and backoff through ConnectionRefresher.

import Foundation

/// Telegram messages (TDLib) are a separate, signed-in connection.
public enum BuiltInConnection: String, Codable, Sendable, CaseIterable, Hashable {
    case telegramChannel

    public var host: String { "t.me" }
    public var minimumInterval: TimeInterval { 60 * 60 }

    public func disclosure() -> String {
        "Counterphase reads the public web preview of channels you add from t.me about once an hour. Only the channel's address is requested; nothing about you or your mail is sent, and you stay signed out."
    }
}

public enum ConnectionAddress {
    /// A Telegram channel's public name from `@name`, `name`, `t.me/name`, `t.me/s/name` or `telegram.me/name`.
    /// Invite links (`t.me/+…`, `joinchat`) and message links keep only the channel. Nil when it cannot be a name.
    public static func telegramChannel(_ input: String) -> String? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("@") { s.removeFirst() }
        for prefix in ["https://", "http://"] where s.lowercased().hasPrefix(prefix) { s = String(s.dropFirst(prefix.count)) }
        let lower = s.lowercased()
        if let host = ["t.me/", "www.t.me/", "telegram.me/", "www.telegram.me/"].first(where: { lower.hasPrefix($0) }) {
            var parts = s.dropFirst(host.count).split(separator: "/").map(String.init)
            if parts.first?.lowercased() == "s" { parts.removeFirst() }
            guard let first = parts.first else { return nil }
            s = first
        } else if s.contains("/") || s.contains(".") {
            return nil
        }
        s = String(s.split(separator: "?").first ?? "")
        // Telegram usernames: 5–32 characters, letters, digits and underscores, starting with a letter.
        guard (5...32).contains(s.count), let f = s.first, f.isASCII, f.isLetter,
              s.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }) else { return nil }
        return s
    }

    /// The address stored in the `feed` table and fetched.
    public static func url(_ kind: BuiltInConnection, name: String) -> URL {
        URL(string: "https://t.me/s/\(name)")!
    }

    /// Which built-in connection a stored feed address belongs to, with its name.
    public static func connection(of url: URL) -> (kind: BuiltInConnection, name: String)? {
        guard url.scheme == "https", let host = url.host(percentEncoded: false)?.lowercased() else { return nil }
        let parts = url.path(percentEncoded: false).split(separator: "/").map(String.init)
        if host == "t.me", parts.count == 2, parts[0] == "s" { return (.telegramChannel, parts[1]) }
        return nil
    }

    public static func handles(_ url: URL) -> Bool { connection(of: url) != nil }

    /// The name shown before the first fetch brings the channel's own title.
    public static func label(_ kind: BuiltInConnection, name: String) -> String {
        "@\(name)"
    }
}
