import Foundation

public enum RetiredFeed: String, LocalizedError {
    case reddit

    public var errorDescription: String? { "Reddit no longer allows apps to read its feeds." }

    public static func matching(_ host: String?) -> Self? {
        guard let host else { return nil }
        let name = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        return name == "reddit.com" || name.hasSuffix(".reddit.com") ? .reddit : nil
    }

    public static func at(_ address: String) -> Self? {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = URL(string: text.contains("://") ? text : "https://" + text)
        return matching(url?.host(percentEncoded: false))
    }
}
