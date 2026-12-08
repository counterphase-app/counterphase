// Kept text made readable (3 December 2026): every HTML character reference decoded (the full HTML5 table, numeric
// ones too) and the invisible padding newsletters put in their preheader removed. A preheader is often hundreds of
// "&#847; &#8199; &#173;" (combining grapheme joiner, figure space, soft hyphen) so mail apps show only the teaser;
// left in, they show as rows of entities or blank lines in previews, gists, Focus and summaries.

import Foundation

public enum ReadableText {
    /// Entities decoded, invisible padding removed, spaces folded within lines, blank lines at most one in a row.
    public static func clean(_ text: String) -> String {
        tidy(stripInvisible(decodeEntities(text)))
    }

    /// Every character reference, named (HTML5) or numeric. Text without "&" is returned as is.
    public static func decodeEntities(_ text: String) -> String {
        text.contains("&") ? HTMLEntities.unescape(text) : text
    }

    /// Removed wherever they are: the combining grapheme joiner, soft hyphen, zero-width space, word joiner, byte-order
    /// mark and Mongolian vowel separator.
    static let dropped: Set<UInt32> = [0x034F, 0x00AD, 0x200B, 0x2060, 0xFEFF, 0x180E]
    /// Read as an ordinary space: figure space, non-breaking spaces, punctuation space.
    static let spaces: Set<UInt32> = [0x2007, 0x00A0, 0x202F, 0x2008]

    /// The invisible padding removed. The zero-width joiner stays inside an emoji sequence (👩‍💻) and the zero-width
    /// non-joiner between two letters (Persian, for instance); anywhere else both are padding.
    public static func stripInvisible(_ text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        guard scalars.contains(where: { dropped.contains($0.value) || spaces.contains($0.value) || $0.value == 0x200C || $0.value == 0x200D })
        else { return text }
        var out = String.UnicodeScalarView()
        for (i, s) in scalars.enumerated() {
            let v = s.value
            if dropped.contains(v) { continue }
            if spaces.contains(v) { out.append(" "); continue }
            if v == 0x200D || v == 0x200C {
                let before = out.last, after = scalars[(i + 1)...].first { !dropped.contains($0.value) }
                guard let before, let after else { continue }
                if v == 0x200D, isEmojiPart(before), after.properties.isEmoji { out.append(s) }
                if v == 0x200C, before.properties.isAlphabetic, after.properties.isAlphabetic { out.append(s) }
                continue
            }
            out.append(s)
        }
        return String(out)
    }

    private static func isEmojiPart(_ s: Unicode.Scalar) -> Bool {
        s.value == 0xFE0F || s.properties.isEmojiModifier || (s.properties.isEmoji && !s.isASCII)
    }

    /// Spaces and tabs folded to one within each line and trimmed at its ends; runs of blank lines to one.
    static func tidy(_ text: String) -> String {
        var lines: [Substring] = []
        var blank = 0
        for raw in text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
            let line = fold(raw)
            if line.isEmpty {
                blank += 1
                if blank == 1, !lines.isEmpty { lines.append("") }
            } else {
                blank = 0
                lines.append(Substring(line))
            }
        }
        while lines.last?.isEmpty == true { lines.removeLast() }
        return lines.joined(separator: "\n")
    }

    private static func fold(_ line: Substring) -> String {
        var out = ""
        var space = false
        for ch in line {
            if ch == " " || ch == "\t" || (ch.isWhitespace && !ch.isNewline) {
                space = !out.isEmpty
            } else {
                if space { out.append(" "); space = false }
                out.append(ch)
            }
        }
        return out
    }
}
