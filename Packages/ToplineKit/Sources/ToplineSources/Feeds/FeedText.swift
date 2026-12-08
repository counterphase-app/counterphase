import Foundation

enum FeedText {
    static let blockTags: Set<String> = [
        "article", "blockquote", "br", "div", "h1", "h2", "h3", "h4", "h5", "h6",
        "hr", "li", "ol", "p", "pre", "section", "table", "tr", "ul",
    ]

    private static let blockPattern = "</?(?:\(blockTags.sorted().joined(separator: "|")))\\b[^>]*>"
    private static let namedEntities: [Substring: String] = [
        "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " ",
        "ndash": "–", "mdash": "—", "hellip": "…", "rsquo": "’", "lsquo": "‘",
        "rdquo": "”", "ldquo": "“", "copy": "©", "reg": "®", "trade": "™", "bull": "•",
    ]

    static func plain(_ input: String) -> String {
        var text = input.replacingOccurrences(of: #"(?s)<!--.*?-->|<(script|style)\b[^>]*>.*?</\1\s*>"#,
                                              with: "", options: [.regularExpression, .caseInsensitive])
        text = text.replacingOccurrences(of: blockPattern, with: "\n", options: [.regularExpression, .caseInsensitive])
        text = text.replacingOccurrences(of: #"</?[A-Za-z](?:[^<>"']|"[^"]*"|'[^']*')*>"#,
                                         with: "", options: .regularExpression)
        let entities = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/
        text = text.replacing(entities) { match in
            let name = match.output.1
            if let decoded = namedEntities[name] { return decoded }
            guard name.hasPrefix("#") else { return String(match.output.0) }
            let hex = name.hasPrefix("#x")
            guard let code = UInt32(name.dropFirst(hex ? 2 : 1), radix: hex ? 16 : 10),
                  let scalar = Unicode.Scalar(code), !CharacterSet.controlCharacters.contains(scalar) else {
                return String(match.output.0)
            }
            return String(scalar)
        }
        text = text.split(whereSeparator: \.isNewline)
            .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
        let limit = 64 * 1024
        guard text.utf8.count > limit else { return text }
        var bytes = 0
        let prefix = text.unicodeScalars.prefix { scalar in
            bytes += scalar.utf8.count
            return bytes <= limit
        }
        return String(prefix)
    }
}
