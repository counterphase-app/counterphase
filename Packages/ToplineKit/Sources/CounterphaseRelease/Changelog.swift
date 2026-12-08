// Release notes from CHANGELOG.md: the section for one version, as Markdown (GitHub Release) or as the small HTML
// Sparkle shows in its update window. Only the Markdown the changelog uses: ### headings, "- " lists, paragraphs,
// **bold**, *italic*, `code` and [links](https://…). Everything else is escaped, never passed through as HTML.

import Foundation

public enum Changelog {
    /// The body under the heading for `version` ("## 0.2.0", "## [0.2.0]", "## 0.2.0 — 3 December 2026", "## v0.2.0"),
    /// up to the next "## " heading. Nil when there is no such heading or the section is empty.
    public static func section(for version: String, in changelog: String) -> String? {
        var body: [String] = []
        var inside = false, found = false
        for line in changelog.components(separatedBy: .newlines) {
            if line.hasPrefix("## ") {
                if inside { break }
                inside = headingVersion(line) == version
                found = found || inside
                continue
            }
            if inside { body.append(line) }
        }
        let text = body.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return found && !text.isEmpty ? text : nil
    }

    /// The version a "## " heading names: its first word, without brackets or a leading "v".
    static func headingVersion(_ line: String) -> String? {
        let words = line.dropFirst(3).split(whereSeparator: { $0 == " " || $0 == "\t" })
        guard var w = words.first.map(String.init) else { return nil }
        w = w.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if w.hasPrefix("v") || w.hasPrefix("V") { w.removeFirst() }
        return w
    }

    /// The section's Markdown as HTML.
    public static func html(fromMarkdown markdown: String) -> String {
        var out: [String] = []
        var paragraph: [String] = []
        var listOpen = false
        func flushParagraph() {
            guard !paragraph.isEmpty else { return }
            out.append("<p>" + inline(paragraph.joined(separator: " ")) + "</p>")
            paragraph = []
        }
        func closeList() { if listOpen { out.append("</ul>"); listOpen = false } }

        for raw in markdown.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { flushParagraph(); closeList(); continue }
            if line.hasPrefix("#") {
                flushParagraph(); closeList()
                let level = min(6, max(3, line.prefix(while: { $0 == "#" }).count))
                let text = line.drop(while: { $0 == "#" }).trimmingCharacters(in: .whitespaces)
                out.append("<h\(level)>\(inline(text))</h\(level)>")
            } else if line.hasPrefix("- ") || line.hasPrefix("* ") {
                flushParagraph()
                if !listOpen { out.append("<ul>"); listOpen = true }
                out.append("<li>" + inline(String(line.dropFirst(2))) + "</li>")
            } else if listOpen, raw.hasPrefix("  ") {
                // A wrapped list item: joins the item above.
                if let last = out.popLast(), last.hasSuffix("</li>") {
                    out.append(String(last.dropLast(5)) + " " + inline(line) + "</li>")
                }
            } else {
                closeList()
                paragraph.append(line)
            }
        }
        flushParagraph(); closeList()
        return out.joined(separator: "\n")
    }

    public static func escape(_ s: String) -> String {
        var r = ""
        for c in s {
            switch c {
            case "&": r += "&amp;"
            case "<": r += "&lt;"
            case ">": r += "&gt;"
            case "\"": r += "&quot;"
            default: r.append(c)
            }
        }
        return r
    }

    /// Inline Markdown: code first (its contents are not formatted), then links, bold and italic, all over escaped text.
    static func inline(_ text: String) -> String {
        var result = ""
        var rest = Substring(text)
        while let tick = rest.firstIndex(of: "`") {
            let after = rest.index(after: tick)
            guard let close = rest[after...].firstIndex(of: "`") else { break }
            result += formatted(String(rest[..<tick]))
            result += "<code>" + escape(String(rest[after..<close])) + "</code>"
            rest = rest[rest.index(after: close)...]
        }
        return result + formatted(String(rest))
    }

    private static func formatted(_ text: String) -> String {
        var s = escape(text)
        // [text](https://…): only web links; anything else stays as written.
        s = s.replacingOccurrences(of: #"\[([^\]]+)\]\((https?://[^\s)]+)\)"#, with: "<a href=\"$2\">$1</a>", options: .regularExpression)
        s = s.replacingOccurrences(of: #"\*\*([^*]+)\*\*"#, with: "<strong>$1</strong>", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?<![*\w])\*([^*\s][^*]*)\*(?![*\w])"#, with: "<em>$1</em>", options: .regularExpression)
        return s
    }
}
