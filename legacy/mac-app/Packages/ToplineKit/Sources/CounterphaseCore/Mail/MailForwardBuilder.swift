// Forward (8 December 2026). The subject and plain text of a forwarded mail, as the New message sheet shows them before
// the reader edits and sends. Pure: no store, no network. Nothing here sends; Forward only opens New message.
//
//     <intro, when given>
//
//     ---------- Forwarded message ----------
//     From: Sam Example <sam@example.test>
//     Date: Mon, 7 Dec 2026 at 09:30
//     Subject: Invoice 42
//     To: you@example.test
//
//     <the original text>

import Foundation

public enum MailForwardBuilder {
    /// The separator line Gmail and most clients use, so the forwarded part reads the same everywhere.
    public static let separator = "---------- Forwarded message ----------"
    /// The original text is cut here so a huge message never floods the composer.
    public static let maxOriginal = 100_000

    /// "Fwd: " in front, unless the subject already starts with "Fwd:" or "Fw:" (any case).
    public static func subject(for original: String) -> String {
        let s = oneLine(original)
        if s.range(of: #"^(?:fwd?)\s*:"#, options: [.regularExpression, .caseInsensitive]) != nil { return s }
        return s.isEmpty ? "Fwd:" : "Fwd: " + s
    }

    /// The body: the intro (when non-empty), a blank line, the forwarded header block and the original text. With no
    /// intro, two empty lines come first so the reader can type above the forwarded part.
    public static func body(from: String, address: String, date: Date, subject: String, to: String, originalBody: String,
                            intro: String = "", timeZone: TimeZone = .current) -> String {
        var header = [separator, "From: " + sender(name: from, address: address), "Date: " + format(date, timeZone),
                      "Subject: " + oneLine(subject)]
        let recipients = oneLine(to)
        if !recipients.isEmpty { header.append("To: " + recipients) }
        let original = clean(originalBody)
        let block = header.joined(separator: "\n") + (original.isEmpty ? "" : "\n\n" + original)
        let note = intro.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return (note.isEmpty ? "\n\n" : note + "\n\n") + block
    }

    /// "Sam Example <sam@example.test>", or whichever of the two is known.
    static func sender(name: String, address: String) -> String {
        let n = oneLine(name).replacingOccurrences(of: "\"", with: "")
        let a = oneLine(address)
        if a.isEmpty { return n }
        if n.isEmpty || n.lowercased() == a.lowercased() { return a }
        return "\(n) <\(a)>"
    }

    /// "Mon, 7 Dec 2026 at 09:30", in British English.
    static func format(_ date: Date, _ timeZone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = timeZone
        f.dateFormat = "EEE, d MMM yyyy 'at' HH:mm"
        return f.string(from: date)
    }

    /// No line breaks or control characters in a header value.
    static func oneLine(_ s: String) -> String {
        String(s.unicodeScalars.map { $0.value < 32 || $0.value == 127 ? " " : Character($0) })
            .split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
    }

    /// Unix line endings, no trailing blank lines, bounded.
    static func clean(_ s: String) -> String {
        let text = s.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.count > maxOriginal ? String(trimmed.prefix(maxOriginal)) + "\n[…]" : trimmed
    }
}
