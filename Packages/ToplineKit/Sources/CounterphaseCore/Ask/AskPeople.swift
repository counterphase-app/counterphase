// Questions about a person in Ask (7 December 2026, Marc's screenshot: the Brief's Ask was asked about someone whose
// X posts were in Favourite people on X and answered "<person>'s email discusses sodium-ion batteries", citing an
// unrelated newsletter). Retrieval matched words in titles, the feed's name and text, never who wrote an item, and the
// X card's text names only the @handle, so the person's own item was never found; the model then credited the
// nearest item to them.
//
// Now a question that names someone Counterphase knows (an item's author or sender, a favourite person, an @handle)
// resolves to an `AskPersonQuery`: their own items rank first, the prompt says which items are theirs, and
// `AskAttribution` drops a sentence that names them while citing only an item they neither wrote nor are mentioned in.

import Foundation

/// A favourite person with their @handles on X (Favourite people), so a name in a question finds their X posts.
public struct AskPerson: Sendable, Hashable {
    public var name: String
    /// Handles without "@".
    public var handles: [String]

    public init(name: String, handles: [String] = []) {
        self.name = name
        self.handles = handles.map { $0.hasPrefix("@") ? String($0.dropFirst()) : $0 }
    }
}

/// The person a question is about.
public struct AskPersonQuery: Sendable, Hashable {
    /// How the answer names them: "Alex Example", else "@alexex".
    public var display: String
    /// Normalised full names ("alex example").
    public var names: [String]
    /// Lowercased handles without "@".
    public var handles: [String]

    public init(display: String, names: [String], handles: [String]) {
        self.display = display; self.names = names; self.handles = handles
    }

    /// The person `question` names, from the items' authors and handles and the favourite people; nil when it names
    /// nobody Counterphase knows. Multi-word names match as whole words in any case; a one-word name must be written
    /// with a capital ("Asianometry", never "today"); handles match with or without "@".
    public static func resolve(_ question: String, items: [AskItem], people: [AskPerson] = []) -> AskPersonQuery? {
        let t = padded(question)
        let written = Set(GrokXRouting.handles(in: question).map { $0.lowercased() })
        var names: [String] = [], handles: [String] = [], display: String?

        func add(name: String, handles hs: [String]) {
            let n = norm(name)
            if !n.isEmpty, !names.contains(n) { names.append(n) }
            for h in hs.map({ $0.lowercased() }) where !h.isEmpty && !handles.contains(h) { handles.append(h) }
            if display == nil, !n.isEmpty { display = name.trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        func handleWritten(_ hs: [String]) -> Bool {
            hs.contains { h in
                let l = h.lowercased()
                return written.contains(l) || (l.count >= 4 && t.contains(" \(l) "))
            }
        }

        for p in people where namedAsWritten(p.name, in: question, padded: t) || handleWritten(p.handles) {
            add(name: p.name, handles: p.handles)
        }
        var seenAuthors = Set<String>()
        for item in items {
            let key = item.author.lowercased() + "|" + item.handles.joined(separator: ",").lowercased()
            guard !key.isEmpty, key != "|", seenAuthors.insert(key).inserted else { continue }
            let known = !handles.isEmpty && item.handles.contains { handles.contains($0.lowercased()) }
            if namedAsWritten(item.author, in: question, padded: t) || handleWritten(item.handles) || known {
                add(name: item.author, handles: item.handles)
            }
        }
        // A handle nobody here has: still a person to look for (nothing found says so).
        for h in GrokXRouting.handles(in: question) where !handles.contains(h.lowercased()) { handles.append(h.lowercased()) }
        guard !names.isEmpty || !handles.isEmpty else { return nil }
        return AskPersonQuery(display: display ?? "@" + (GrokXRouting.handles(in: question).first ?? handles[0]),
                              names: names, handles: handles)
    }

    /// True when `item` is by this person: one of their handles, or their name as its author.
    public func owns(_ item: AskItem) -> Bool {
        if item.handles.contains(where: { handles.contains($0.lowercased()) }) { return true }
        let a = Self.norm(item.author)
        guard !a.isEmpty else { return false }
        if names.contains(a) { return true }
        let pa = " \(a) "
        return names.contains { $0.contains(" ") && pa.contains(" \($0) ") }
    }

    /// True when `text` names this person: a full name, a first or last name of four letters or more, or a handle.
    public func isNamed(in text: String) -> Bool {
        let t = Self.padded(text)
        for n in names {
            if t.contains(" \(n) ") { return true }
            let parts = n.split(separator: " ")
            if parts.count > 1, parts.contains(where: { $0.count >= 4 && t.contains(" \($0) ") }) { return true }
        }
        return handles.contains { t.contains(" \($0) ") }
    }

    /// True when the item's own words mention this person (a newsletter quoting them may be cited about them).
    public func isMentioned(in item: AskItem) -> Bool {
        isNamed(in: [item.title, item.detail, String(item.content.prefix(24_000))].joined(separator: "\n"))
    }

    // MARK: Text

    static func norm(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_GB"))
            .replacingOccurrences(of: #"[^\p{L}\p{N}_]+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    static func padded(_ s: String) -> String { " " + norm(s) + " " }

    /// A name written in the question: several words in any case, or one word of five letters or more with a capital.
    static func namedAsWritten(_ name: String, in question: String, padded t: String) -> Bool {
        let n = norm(name)
        guard n.count >= 4, t.contains(" \(n) ") else { return false }
        if n.contains(" ") { return true }
        guard n.count >= 5 else { return false }
        let words = question.split(whereSeparator: { !$0.isLetter && !$0.isNumber && $0 != "_" })
        return words.contains { w in norm(String(w)) == n && w.first?.isUppercase == true }
    }
}

/// The code check on an answer about a person (written by Counterphase, after the model): a sentence that names the
/// person and cites an item they neither wrote nor are mentioned in loses that citation, and the sentence goes when
/// none of its citations is left. Nil when nothing grounded is left (the answer becomes "Nothing from <person> here").
public enum AskAttribution {
    public static func check(_ answer: String, items: [AskItem], person: AskPersonQuery) -> String? {
        let pattern = #"\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]"#
        guard let cite = try? NSRegularExpression(pattern: pattern) else { return answer }
        func allowed(_ n: Int) -> Bool {
            guard n >= 1, n <= items.count else { return true }    // the parser drops numbers outside the list
            let it = items[n - 1]
            return person.owns(it) || person.isMentioned(in: it)
        }
        var changed = false
        var kept: [String] = []
        for sentence in sentences(answer) {
            let ns = sentence as NSString
            let matches = cite.matches(in: sentence, range: NSRange(location: 0, length: ns.length))
            guard !matches.isEmpty, person.isNamed(in: sentence) else { kept.append(sentence); continue }
            var out = sentence
            var anyLeft = false
            for m in matches.reversed() {
                let numbers = ns.substring(with: m.range(at: 1)).split(separator: ",")
                    .compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
                let good = numbers.filter(allowed)
                if !good.isEmpty { anyLeft = true }
                guard good.count != numbers.count else { continue }
                changed = true
                let r = Range(m.range, in: out)!
                out.replaceSubrange(r, with: good.isEmpty ? "" : "[" + good.map(String.init).joined(separator: "][") + "]")
            }
            if anyLeft { kept.append(out.replacingOccurrences(of: " .", with: ".")) } else { changed = true }
        }
        guard changed else { return answer }
        let result = kept.joined().trimmingCharacters(in: .whitespacesAndNewlines)
        let hasCitation = cite.firstMatch(in: result, range: NSRange(location: 0, length: (result as NSString).length)) != nil
        return result.isEmpty || !hasCitation ? nil : result
    }

    /// Sentences with their trailing citations and spacing, so joining them gives the text back.
    static func sentences(_ text: String) -> [String] {
        let pattern = #"[^.!?\n]*(?:[.!?]+|\n|$)(?:\s*\[\d{1,3}(?:\s*,\s*\d{1,3})*\])*[ \t]*\n*"#
        guard let re = try? NSRegularExpression(pattern: pattern) else { return [text] }
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length))
            .filter { $0.range.length > 0 }.map { ns.substring(with: $0.range) }
    }
}
