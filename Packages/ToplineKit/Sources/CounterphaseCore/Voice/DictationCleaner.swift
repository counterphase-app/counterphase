// Voice dictation clean-up (8 December 2026): a fast, deterministic pass over what the on-device speech model heard,
// before it lands in a text field. No model, no network, no allocation-heavy regexes: one tokenising walk per line.
//
// - Strips standalone hesitation fillers ("um", "umm", "uh", "eh", "er", "erm", "ah", "euh", "hmm", "äh"…), never a
//   real word that merely starts with one ("umbrella", "earth", "ahead", "her", "error"). Fillers that are real words
//   in a language are kept there ("er" in German, Dutch and the Scandinavian languages; "um" in Portuguese).
// - Collapses an immediate accidental repeat ("I I want", "the the", "je je veux", "th- the"), except where a doubled
//   word is grammatical or deliberate ("that that", "had had", "nous nous", "very very").
// - Tidies the punctuation a removed filler or a pause leaves behind (", ," → ",", " ." → "."), collapses spaces and
//   capitalises sentence starts.
// - `.compact` (Search, Ask, Quick add, agent bars) never adds a full stop and drops a lone trailing one; `.prose`
//   (Mail, notes) ends the text with a full stop when it ends on a word.
//
// Foundation only: the iPhone app links CounterphaseCore too.

import Foundation

/// Where dictated text goes, which decides how it is finished.
public enum DictationMode: String, Sendable, Codable, CaseIterable {
    /// Search, Ask, Quick add and agent bars: no full stop added, a lone trailing one dropped.
    case compact
    /// Mail replies, new messages and notes: sentence capitals and a closing full stop.
    case prose
}

public enum DictationCleaner {
    /// The cleaned text. `language` is a BCP 47 code or bare language ("en-GB", "fr", "de"); nil is treated as English.
    /// `continuing`: the words go after text that has not finished its sentence ("Find" + "mail from Sam"), so the
    /// first word is not given a capital.
    public static func clean(_ text: String, mode: DictationMode, language: String? = nil, continuing: Bool = false) -> String {
        let lang = languageCode(language)
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
        var cleaned: [[Token]] = lines.map { line in
            var tokens = tokenise(line)
            tokens = removeFillers(tokens, language: lang)
            tokens = collapseRepeats(tokens)
            tokens = tidyPunctuation(tokens)
            return tokens
        }
        // A closing full stop in prose; none, and a lone one dropped, in compact.
        if let last = cleaned.lastIndex(where: { !$0.isEmpty }) {
            switch mode {
            case .prose:
                if case .word = cleaned[last].last { cleaned[last].append(.punct(".", spaced: false)) }
            case .compact:
                let terminals = cleaned.joined().filter { if case .punct(let p, _, _) = $0 { return isSentenceEnd(p) } else { return false } }
                if terminals.count == 1, case .punct(".", _, _)? = cleaned[last].last { cleaned[last].removeLast() }
            }
        }
        var out: [String] = []
        for (i, tokens) in cleaned.enumerated() {
            // Each new line starts a sentence in prose; a compact field is one line anyway.
            let starts = i == 0 ? !continuing : mode == .prose
            out.append(render(capitalise(tokens, startsSentence: starts, language: lang)))
        }
        // Blank lines from the speech model's paragraphs survive; trailing and leading ones do not.
        return out.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// `dictated` added after what the field already holds, with one space between them when needed.
    public static func join(_ existing: String, _ dictated: String) -> String {
        guard !dictated.isEmpty else { return existing }
        guard let last = existing.last else { return dictated }
        return last.isWhitespace ? existing + dictated : existing + " " + dictated
    }

    /// Whether words added after `existing` carry on its sentence: it has text and does not end with a full stop,
    /// question mark, exclamation mark or a new line.
    public static func continuesSentence(_ existing: String) -> Bool {
        if existing.last?.isNewline == true { return false }
        guard let last = existing.last(where: { !$0.isWhitespace }) else { return false }
        return !(last == "." || last == "?" || last == "!" || last == "…")
    }

    /// Whether `word` on its own is a hesitation filler in `language` (nil: English).
    public static func isFiller(_ word: String, language: String? = nil) -> Bool {
        isFillerWord(word, language: languageCode(language))
    }

    // MARK: - Tokens

    enum Token: Equatable {
        case word(String)
        /// `spaced`: there was a space before it (French "Bonjour !"). `artefact`: a comma left by a removed filler.
        case punct(String, spaced: Bool, artefact: Bool = false)
    }

    /// Punctuation that a pause or a removed filler can leave stranded. Quotes, brackets and symbols stay with words.
    static let softPunctuation: Set<Character> = [",", ";", ":", ".", "?", "!", "…"]

    static func tokenise(_ line: Substring) -> [Token] {
        var tokens: [Token] = []
        for chunk in line.split(whereSeparator: { $0.isWhitespace }) {
            var body = Substring(chunk)
            var leading = Substring("")
            while let c = body.first, softPunctuation.contains(c) { leading.append(c); body = body.dropFirst() }
            var trailing = ""
            while let c = body.last, softPunctuation.contains(c) { trailing.insert(c, at: trailing.startIndex); body = body.dropLast() }
            // An abbreviation keeps its own last dot: "e.g.," is the word "e.g." and a comma.
            if body.contains("."), trailing.first == "." {
                body = Substring(String(body) + ".")
                trailing.removeFirst()
            }
            var first = true
            for unit in punctuationUnits(String(leading)) {
                tokens.append(.punct(unit, spaced: first))
                first = false
            }
            if !body.isEmpty {
                tokens.append(.word(String(body)))
                first = false
            }
            for unit in punctuationUnits(trailing) {
                tokens.append(.punct(unit, spaced: first))
                first = false
            }
        }
        return tokens
    }

    /// "..." stays one unit; every other mark is its own.
    static func punctuationUnits(_ s: String) -> [String] {
        var units: [String] = []
        var dots = 0
        func flushDots() {
            if dots == 1 { units.append(".") } else if dots > 1 { units.append(String(repeating: ".", count: dots)) }
            dots = 0
        }
        for c in s {
            if c == "." { dots += 1; continue }
            flushDots()
            units.append(String(c))
        }
        flushDots()
        return units
    }

    // MARK: - Fillers

    /// Hesitation sounds after repeated letters are folded ("ummm" → "um", "ehhh" → "eh", "errr" → "er").
    static let fillers: Set<String> = ["um", "uh", "uhm", "eh", "ehm", "er", "erm", "ah", "euh", "euhm", "hm", "äh", "ähm", "öh", "öhm"]
    /// Languages where "er" is a real word ("he" in German; "there" in Dutch; "is" or "you" in the Nordic languages).
    static let erIsAWord: Set<String> = ["de", "nl", "da", "nb", "nn", "no", "sv", "is", "fo", "lb", "af"]
    /// Languages where "um" is a real word ("a" or "one" in Portuguese).
    static let umIsAWord: Set<String> = ["pt", "gl"]

    static func isFillerWord(_ word: String, language: String) -> Bool {
        guard word.count <= 8, word.allSatisfy(\.isLetter) else { return false }
        // An acronym said on purpose: "ER", "UM", "AH".
        if word.count >= 2, word == word.uppercased(), word != word.lowercased() { return false }
        let lower = word.lowercased()
        var folded = ""
        for c in lower where folded.last != c { folded.append(c) }
        switch folded {
        case "er", "erm": return !erIsAWord.contains(language)
        case "um": return !umIsAWord.contains(language)
        case "m": return lower.count >= 3                      // "mmm", never a lone "m"
        case "em": return lower.filter { $0 == "m" }.count >= 2 // "emm", never "em"
        default: return fillers.contains(folded)
        }
    }

    static func removeFillers(_ tokens: [Token], language: String) -> [Token] {
        var out: [Token] = []
        var i = 0
        while i < tokens.count {
            if case .word(let w) = tokens[i], isFillerWord(w, language: language) {
                // The comma after it goes with it ("um, I think" → "I think"); the one before it is kept, but marked,
                // so "I, um, I want" can still lose its repeat.
                if i + 1 < tokens.count, case .punct(",", _, _) = tokens[i + 1] { i += 1 }
                if case .punct(",", let spaced, _)? = out.last {
                    out[out.count - 1] = .punct(",", spaced: spaced, artefact: true)
                }
                i += 1
                continue
            }
            out.append(tokens[i])
            i += 1
        }
        return out
    }

    // MARK: - Repeats

    /// Doubled on purpose or by grammar: "that that", "had had", "is is", "nous nous", "vous vous", "die die",
    /// "very very", "no no".
    static let keepsDoubled: Set<String> = [
        "that", "had", "is", "very", "really", "so", "no", "yes", "bye", "ha", "haha", "go", "well", "knock", "chop",
        "nous", "vous", "oui", "non", "très", "si", "sí", "bien",
        "die", "das", "der", "dass", "ja", "nee", "dat",
    ]

    static func isPlainWord(_ w: String) -> Bool {
        !w.isEmpty && w.allSatisfy { $0.isLetter || $0 == "'" || $0 == "’" }
    }

    static func collapseRepeats(_ tokens: [Token]) -> [Token] {
        var out: [Token] = []
        for token in tokens {
            guard case .word(let w) = token else { out.append(token); continue }
            let lower = w.lowercased()
            // "I I want", "the the".
            if case .word(let prev)? = out.last, isPlainWord(w), prev.lowercased() == lower, !keepsDoubled.contains(lower) {
                continue
            }
            // "I, um, I want": a comma left by a removed filler between the same two words.
            if out.count >= 2, case .punct(",", _, true) = out[out.count - 1], case .word(let prev) = out[out.count - 2],
               isPlainWord(w), prev.lowercased() == lower, !keepsDoubled.contains(lower) {
                out.removeLast()
                continue
            }
            // "th- the": a cut-off start of the next word.
            if case .word(let prev)? = out.last, prev.count >= 2, prev.hasSuffix("-") {
                let stem = prev.dropLast().lowercased()
                if stem.allSatisfy(\.isLetter), lower.count > stem.count, lower.hasPrefix(stem) {
                    out.removeLast()
                }
            }
            out.append(token)
        }
        return out
    }

    // MARK: - Punctuation

    static func isSentenceEnd(_ p: String) -> Bool { p == "." || p == "?" || p == "!" }

    static func strength(_ p: String) -> Int {
        switch p {
        case "?", "!": 3
        case ".", "…": 2
        case ";", ":": 1
        default: p.hasPrefix("..") ? 2 : 0
        }
    }

    /// Runs of marks with no word between them become one ("word , ." → "word."); marks before the first word go.
    static func tidyPunctuation(_ tokens: [Token]) -> [Token] {
        var out: [Token] = []
        var run: [Token] = []
        var sawWord = false
        func flush() {
            defer { run.removeAll() }
            guard sawWord, !run.isEmpty else { return }
            if run.count == 1 { out.append(run[0]); return }
            let marks = run.map { if case .punct(let p, _, _) = $0 { p } else { "" } }
            if marks.allSatisfy({ $0 == "?" || $0 == "!" }) { out.append(contentsOf: run); return }   // "?!" on purpose
            var best = 0
            for (i, m) in marks.enumerated() where strength(m) > strength(marks[best]) { best = i }
            if case .punct(let p, let spaced, _) = run[best] {
                // The kept mark sits where the run started.
                let firstSpaced: Bool = { if case .punct(_, let s, _) = run[0] { s } else { spaced } }()
                out.append(.punct(p, spaced: firstSpaced))
            }
        }
        for token in tokens {
            switch token {
            case .punct: run.append(token)
            case .word:
                flush()
                sawWord = true
                out.append(token)
            }
        }
        flush()
        return out
    }

    // MARK: - Capitals and output

    static func capitalise(_ tokens: [Token], startsSentence: Bool, language: String) -> [Token] {
        var out = tokens
        var start = startsSentence
        for i in out.indices {
            switch out[i] {
            case .punct(let p, _, _):
                if isSentenceEnd(p) { start = true }
            case .word(let w):
                var word = w
                if language == "en", word == "i" || word.hasPrefix("i'") || word.hasPrefix("i’") { word = "I" + word.dropFirst() }
                if start { word = capitalisedFirstLetter(word) }
                out[i] = .word(word)
                start = false
            }
        }
        return out
    }

    /// "hello" → "Hello"; "iPhone", "eBay", addresses and links are left as they are.
    static func capitalisedFirstLetter(_ word: String) -> String {
        guard !word.contains("@"), !word.contains("://"), !word.lowercased().hasPrefix("www.") else { return word }
        guard let idx = word.firstIndex(where: \.isLetter) else { return word }
        let c = word[idx]
        guard c.isLowercase else { return word }
        if word[word.index(after: idx)...].contains(where: \.isUppercase) { return word }
        return word.replacingCharacters(in: idx...idx, with: String(c).uppercased())
    }

    static func render(_ tokens: [Token]) -> String {
        var s = ""
        for token in tokens {
            switch token {
            case .word(let w):
                if !s.isEmpty { s += " " }
                s += w
            case .punct(let p, let spaced, _):
                // French typography keeps its space before ? ! ; : when the speech model wrote one.
                if spaced, ["?", "!", ";", ":"].contains(p), !s.isEmpty { s += " " }
                s += p
            }
        }
        return s
    }

    static func languageCode(_ language: String?) -> String {
        guard let language, !language.isEmpty else { return "en" }
        let code = language.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? language
        return code.lowercased()
    }
}
