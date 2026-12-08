// Output limits for model-written gists and replies (2026-12-06 prompt-injection plan, Slice C).
// Replies and gists may not contain URLs or email addresses absent from the source item (or reader's own notes).

import Foundation

public enum OutputURLGuard {
    private static let trailingPunctuation = CharacterSet(charactersIn: ".,;:!?)\"'»›]}>")

    /// Extracts normalised URLs (with scheme, `www.`, or bare domain/path) and email addresses from `text`.
    public static func extractTargets(in text: String) -> [String] {
        guard !text.isEmpty else { return [] }
        var seen: Set<String> = []
        var out: [String] = []
        let patterns = [
            // Scheme URLs: https://..., http://..., mailto:..., claude-cli://..., codex://..., etc.
            #"(?i)\b[a-z][a-z0-9+.-]{1,20}://[^\s<>()\"']+"#,
            #"(?i)\bmailto:[^\s<>()\"']+"#,
            // www.domain.tld...
            #"(?i)\bwww\.[a-z0-9.-]+\.[a-z]{2,}(?:/[^\s<>()\"']*)?"#,
            // Bare domain with path or common TLD (e.g. evil.example/steal or attacker.com)
            #"(?i)\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|uk|de|fr|es|it|ch|eu|app|dev|ai|me|info|biz|xyz|site|online|example|invalid|test)(?:/[^\s<>()\"']*)?\b"#,
            // Email addresses
            #"(?i)\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b"#,
        ]
        for pattern in patterns {
            guard let re = try? NSRegularExpression(pattern: pattern) else { continue }
            let ns = text as NSString
            for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                let raw = ns.substring(with: m.range)
                let norm = normalise(raw)
                if !norm.isEmpty, seen.insert(norm).inserted { out.append(norm) }
            }
        }
        return out
    }

    private static func normalise(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while let last = s.unicodeScalars.last, trailingPunctuation.contains(last) {
            s.unicodeScalars.removeLast()
        }
        if s.hasPrefix("https://") { s = String(s.dropFirst(8)) }
        else if s.hasPrefix("http://") { s = String(s.dropFirst(7)) }
        else if s.hasPrefix("mailto:") { s = String(s.dropFirst(7)) }
        if s.hasPrefix("www.") { s = String(s.dropFirst(4)) }
        while s.hasSuffix("/") { s.removeLast() }
        return s
    }

    /// URLs or email addresses present in `output` that do NOT appear in any of `sources`.
    public static func foreignTargets(in output: String, allowedIn sources: [String]) -> [String] {
        let found = extractTargets(in: output)
        guard !found.isEmpty else { return [] }
        let allowed = Set(sources.flatMap { extractTargets(in: $0) })
        let lowerSources = sources.map { $0.lowercased() }
        return found.filter { target in
            if allowed.contains(target) { return false }
            // Also allow exact host/address match when the full URL appeared in a source text.
            return !lowerSources.contains { $0.contains(target) }
        }
    }

    /// True when `output` contains at least one URL or email address absent from `sources`.
    public static func containsForeignURLOrAddress(_ output: String, allowedIn sources: [String]) -> Bool {
        !foreignTargets(in: output, allowedIn: sources).isEmpty
    }

    /// Removes any URL or email address from `output` that is absent from `sources`, tidying leftover whitespace.
    public static func stripForeignURLsAndAddresses(_ output: String, allowedIn sources: [String]) -> String {
        let foreign = Set(foreignTargets(in: output, allowedIn: sources))
        guard !foreign.isEmpty else { return output }

        let combinedPattern = #"(?i)\b[a-z][a-z0-9+.-]{1,20}://[^\s<>()\"']+|\bmailto:[^\s<>()\"']+|\bwww\.[a-z0-9.-]+\.[a-z]{2,}(?:/[^\s<>()\"']*)?|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|uk|de|fr|es|it|ch|eu|app|dev|ai|me|info|biz|xyz|site|online|example|invalid|test)(?:/[^\s<>()\"']*)?\b"#
        guard let re = try? NSRegularExpression(pattern: combinedPattern) else { return output }

        let ns = output as NSString
        let matches = re.matches(in: output, range: NSRange(location: 0, length: ns.length))
        var result = output
        for m in matches.reversed() {
            let raw = ns.substring(with: m.range)
            guard foreign.contains(normalise(raw)), let range = Range(m.range, in: result) else { continue }
            result.replaceSubrange(range, with: "")
        }
        return result
            .replacingOccurrences(of: #"[ \t]{2,}"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #" ([.,;:!?])"#, with: "$1", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
