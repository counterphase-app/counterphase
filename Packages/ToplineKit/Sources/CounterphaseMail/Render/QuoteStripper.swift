// Quoted text and signatures, folded away so a conversation reads as what each person added. Handles the common
// client formats: "On … wrote:" (and a few other languages), ">" blocks, Outlook's "From:/Sent:" header block and
// "Original Message" rule, Gmail's `gmail_quote`, Apple Mail's `blockquote type=cite`, Outlook's `divRplyFwdMsg`.
// Nothing is removed: the folded text stays one click away.

import Foundation

public enum QuoteStripper {
    /// A plain-text message cut into what was written, the quoted earlier mail and the signature.
    public struct Split: Sendable, Equatable {
        public var body: String
        public var quote: String
        public var signature: String
        public var hasFolded: Bool { !quote.isEmpty || !signature.isEmpty }
    }

    static let attribution = [
        #"^on\b.{0,200}\bwrote:?\s*$"#,              // On Mon, 1 Dec 2026 at 09:00, Patricia <p@example.com> wrote:
        #"^am\b.{0,200}\bschrieb.{0,80}:\s*$"#,       // Am 1. Dez. 2026 um 09:00 schrieb Patricia:
        #"^le\b.{0,200}\ba écrit\s*:\s*$"#,           // Le 1 déc. 2026 à 09:00, Patricia a écrit :
        #"^el\b.{0,200}\bescribió:\s*$"#,             // El 1 dic 2026, Patricia escribió:
        #"^il giorno\b.{0,200}\bha scritto:\s*$"#,
        #"^op\b.{0,200}\bschreef.{0,80}:\s*$"#,
    ]
    static let rules = [#"^-{2,}\s*original message\s*-{2,}\s*$"#, #"^-{2,}\s*forwarded message\s*-{2,}\s*$"#,
                        #"^_{10,}\s*$"#, #"^-{5,}\s*ursprüngliche nachricht\s*-{5,}\s*$"#]
    static let signatureStarts = ["-- ", "--", "sent from my iphone", "sent from my ipad", "sent from my mobile", "get outlook for",
                                  "sent from outlook", "envoyé de mon iphone", "von meinem iphone gesendet"]

    /// Splits plain text. The quote starts at the first attribution line, Outlook header block, "Original Message" rule,
    /// or a trailing run of ">" lines; the signature at a "-- " line or a "Sent from my …" line before it.
    public static func split(_ text: String) -> Split {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)
        let quoteAt = quoteStart(lines) ?? lines.count
        var bodyLines = Array(lines[..<quoteAt])
        let quote = lines[quoteAt...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        var signature = ""
        if let sig = bodyLines.firstIndex(where: { line in
            let l = line.trimmingCharacters(in: .whitespaces).lowercased()
            return line == "-- " || line == "--" || signatureStarts.dropFirst(2).contains { l.hasPrefix($0) }
        }), sig > 0 {
            signature = bodyLines[sig...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            bodyLines = Array(bodyLines[..<sig])
        }
        let body = bodyLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        // A message that is all quote (a bare forward) keeps its text in view.
        if body.isEmpty, !quote.isEmpty { return Split(body: quote, quote: "", signature: signature) }
        return Split(body: body, quote: quote, signature: signature)
    }

    static func matches(_ line: String, _ patterns: [String]) -> Bool {
        let l = line.trimmingCharacters(in: .whitespaces)
        return patterns.contains { l.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }
    }

    static func quoteStart(_ lines: [String]) -> Int? {
        for (i, line) in lines.enumerated() {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.isEmpty { continue }
            if matches(t, attribution) || matches(t, rules) { return i }
            // "On Mon, 1 Dec 2026 at 09:00, Patricia" / "<p@example.com> wrote:" split over two lines.
            if t.lowercased().hasPrefix("on "), i + 1 < lines.count, matches(t + " " + lines[i + 1].trimmingCharacters(in: .whitespaces), attribution) {
                return i
            }
            if isOutlookHeader(lines, at: i) { return i }
            if t.hasPrefix(">"), lines[i...].allSatisfy({ let s = $0.trimmingCharacters(in: .whitespaces); return s.isEmpty || s.hasPrefix(">") }) {
                return i
            }
        }
        return nil
    }

    /// "From: …" followed within four lines by "Sent:"/"Date:" and "To:"/"Subject:" (Outlook and many others).
    static func isOutlookHeader(_ lines: [String], at i: Int) -> Bool {
        func key(_ s: String) -> String { s.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "*"))).lowercased() }
        let first = key(lines[i])
        guard first.hasPrefix("from:") || first.hasPrefix("von:") || first.hasPrefix("de :") || first.hasPrefix("de:") else { return false }
        let next = lines[(i + 1)..<min(lines.count, i + 5)].map(key)
        let dated = next.contains { $0.hasPrefix("sent:") || $0.hasPrefix("date:") || $0.hasPrefix("gesendet:") || $0.hasPrefix("envoyé :") }
        let addressed = next.contains { $0.hasPrefix("to:") || $0.hasPrefix("subject:") || $0.hasPrefix("an:") || $0.hasPrefix("betreff:") }
        return dated && addressed
    }

    // MARK: HTML

    /// The marker the folded block carries, so tests and CSS can find it.
    public static let foldClass = "ap-quote"

    /// Folds the earliest quoted block of sanitised HTML into `<details>` with a "…" summary, from the quote (or the
    /// attribution line just above it) to the end. Markup before it is untouched; when nothing looks quoted the input
    /// is returned unchanged.
    public static func foldHTML(_ html: String) -> String {
        guard var start = htmlQuoteStart(html) else { return html }
        // Pull an "On … wrote:" line just above the quote into the fold.
        let windowStart = html.index(start, offsetBy: -min(600, html.distance(from: html.startIndex, to: start)))
        let window = html[windowStart..<start]
        if let open = window.range(of: #"(?s)<(div|p)\b[^>]*>((?!<(div|p)\b).)*?(wrote|schrieb|a écrit|escribió)\s*:?((?!<(div|p)\b).)*$"#,
                                   options: [.regularExpression, .caseInsensitive]) {
            start = open.lowerBound
        }
        let summary = "<summary title=\"Show quoted text\">•••</summary>"
        return String(html[..<start]) + "<details class=\"\(foldClass)\">" + summary + String(html[start...]) + "</details>"
    }

    static func htmlQuoteStart(_ html: String) -> String.Index? {
        let patterns = [
            #"<div\b[^>]*\bclass="[^"]*\bgmail_quote\b"#,
            #"<blockquote\b[^>]*\btype="cite""#,
            #"<div\b[^>]*\bid="(divRplyFwdMsg|appendonsend)""#,
            #"<div\b[^>]*\bclass="[^"]*\b(yahoo_quoted|moz-cite-prefix|protonmail_quote)\b"#,
            #"<hr\b[^>]*>\s*(<[^>]+>\s*)*(<b>)?\s*From:"#,
        ]
        return patterns.compactMap { html.range(of: $0, options: [.regularExpression, .caseInsensitive])?.lowerBound }.min()
    }
}
